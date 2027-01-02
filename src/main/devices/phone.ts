// Phone access: whether paired devices are let in, and all that this needs
// (ADR 0133). The window turns it on and off; a device may not.
import type { PairingCode, PhoneState } from "@shared/phone";
import type { Emit } from "../emit";
import { Lock } from "../loop";
import { changeSettings, devicesPath, notificationsPath, readSettings, type DeviceAccess } from "../settings";
import { Devices } from "./devices";
import { Notifier, type NotifierOptions } from "./notify";
import { DeviceServer, type ServerOptions } from "./server";
import { lack, readTailnet, runTailscale, serve, Tailnet, unserve, type Lack, type Run } from "./tailscale";

export interface PhoneOptions {
  /** The settings.json of the app. */
  settings: string;
  service: ServerOptions["service"] & { Waiting: NotifierOptions["waiting"]; Watched: NotifierOptions["watched"] };
  page: string;
  run?: Run;
  /** The first port on this computer that it tries. */
  local?: number;
  /** Reaches the push services; a test gives its own. */
  request?: typeof fetch;
}

/** The ports of the address that the app offers: 443 and 8443 often have something else. */
const offered = Array.from({ length: 20 }, (_, i) => 8444 + i);
/** The ports on 127.0.0.1. No system gives one of them to a program that asks for any. */
const locals = 28444;

const portOf = (origin: string) => Number(new URL(origin).port || 443);

export class Phone {
  private server: DeviceServer | null = null;
  private devices: Promise<Devices> | null = null;
  private code: PairingCode | null = null;
  /** Why Tailscale refused the last time. Its state does not tell. */
  private refused: Lack | null = null;
  private stopped = false;
  private readonly lock = new Lock();
  private readonly run: Run;
  private readonly notifier: Notifier;

  constructor(private readonly options: PhoneOptions) {
    this.run = options.run ?? runTailscale;
    const { service, settings, request } = options;
    this.notifier = new Notifier({
      file: notificationsPath(settings),
      devices: () => this.known(),
      waiting: (dir) => service.Waiting(dir),
      watched: (dir) => service.Watched(dir),
      front: (device) => !!this.server?.front(device),
      repositories: () => readSettings(settings).repositories,
      request,
    });
  }

  private get access(): DeviceAccess | null {
    return readSettings(this.options.settings).devices;
  }

  private known(): Promise<Devices> {
    return (this.devices ??= Devices.read(devicesPath(this.options.settings)));
  }

  /** emit tells an event to the devices. While none gets in, none is notified either. */
  readonly emit: Emit = (name, data) => {
    if (!this.server) return;
    this.server.emit(name, data);
    this.notifier.hear(name, data);
  };

  /**
   * start lets the devices in again after a start of the app, when that is on.
   * Tailscale keeps what it serves. When it does not serve the app any more,
   * the app says it again, at the address that the devices know.
   */
  start(): Promise<void> {
    this.stopped = false;
    return this.lock.run(async () => {
      const { access } = this;
      if (!access || this.stopped) return;
      await this.listen(access.origin, access.port, 1).catch((e: unknown) => console.error("the app does not answer paired devices:", e));
      const tailnet = await readTailnet(this.run).catch(() => null);
      if (tailnet instanceof Tailnet && new URL(access.origin).hostname === tailnet.host) await this.turnOn(0).catch(() => {});
    });
  }

  /** stop ends all connections, for the end of the app. What is on stays on. */
  async stop(): Promise<void> {
    this.stopped = true; // what is starting now ends by itself
    await this.close();
  }

  private async close(): Promise<void> {
    const { server } = this;
    this.server = null;
    await Promise.all([server?.stop(), this.notifier.stop()]);
  }

  /** PhoneAccess is how it is now. */
  readonly PhoneAccess = async (): Promise<PhoneState> => {
    const devices = await this.known();
    const tailnet = await readTailnet(this.run);
    const { access } = this;
    if (!devices.waits()) this.code = null;
    const found = tailnet instanceof Tailnet ? this.look(tailnet, access) : tailnet;
    // No code for an address that does not lead here.
    return {
      on: !!access,
      ...found,
      origin: access?.origin ?? "",
      port: access ? portOf(access.origin) : tailnet instanceof Tailnet ? await free(tailnet) : offered[0],
      devices: devices.list(),
      code: access && !found.missing ? this.code : null,
    };
  };

  private look(tailnet: Tailnet, access: DeviceAccess | null): Lack {
    if (!access) return this.refused ?? lack("");
    const port = portOf(access.origin);
    if (tailnet.funnel(port)) return lack("funnel");
    if (new URL(access.origin).hostname !== tailnet.host) return lack("serve", { reason: `This computer is now ${tailnet.host} in the tailnet. Devices have to be paired again.` });
    if (!tailnet.ours(port, access.port)) return tailnet.served(port) ? lack("taken") : (this.refused ?? lack("serve"));
    return lack(this.server ? "" : "server");
  }

  /** TurnOnPhone lets devices in at this port of the address, 0 for the one it had or a free one. It also puts right what went away since. */
  readonly TurnOnPhone = (port: number): Promise<void> => this.lock.run(() => this.turnOn(port));

  private async turnOn(wanted: number): Promise<void> {
    if (this.stopped) throw new Error("the app ends");
    if (wanted < 0 || wanted > 65535) throw new Error("a port is a number from 1 to 65535");
    const tailnet = await readTailnet(this.run);
    if (!(tailnet instanceof Tailnet)) return; // PhoneAccess says what is missing
    const before = this.access;
    const had = before && portOf(before.origin);
    // What Tailscale had for another name of this computer nobody can take away.
    const same = before && new URL(before.origin).hostname === tailnet.host;
    const port = wanted || (same && had) || (await free(tailnet));
    if (tailnet.funnel(port)) throw new Error(`port ${port} is on the public internet (Tailscale Funnel); choose another one`);
    const ours = !!before && tailnet.ours(port, before.port);
    if (!ours && (tailnet.served(port) || (await tailnet.busy(port)))) throw new Error(`port ${port} is in use for something else; choose another one`);
    if (before && had !== port) await this.remove(tailnet, before);

    const { origin } = new URL(`https://${tailnet.host}:${port}`);
    if (!this.server || before?.origin !== origin) {
      await this.close();
      await this.listen(origin, before?.port ?? this.options.local ?? locals, 20);
    }
    const local = this.server?.port;
    if (!local) return; // turned off or ended meanwhile
    // Before Tailscale gets it: if the app ended between the two, it would not know what is its own.
    changeSettings(this.options.settings, { devices: { port: local, origin } });
    this.refused = ours && before.port === local ? null : await serve(this.run, port, local);
    if (!this.refused) return;
    if (before) return; // it stays on, and says what is missing
    await this.close();
    changeSettings(this.options.settings, { devices: null });
  }

  /** listen starts the server at the first of so many ports that is free. */
  private async listen(origin: string, from: number, tries: number): Promise<void> {
    const { settings, service, page } = this.options;
    const devices = await this.known();
    for (let port = from; ; port++) {
      const server = new DeviceServer({ service, devices, notifier: this.notifier, page, port, origin, repositories: () => readSettings(settings).repositories });
      try {
        await server.start();
        if (!this.stopped) return void (this.server = server);
      } catch (e) {
        await server.stop();
        if (port - from + 1 >= tries) throw e;
        continue;
      }
      await server.stop();
      throw new Error("the app ends");
    }
  }

  /** TurnOffPhone ends all connections at once. Then it takes the address away. */
  readonly TurnOffPhone = async (): Promise<void> => {
    await this.close();
    return this.lock.run(async () => {
      const { access } = this;
      changeSettings(this.options.settings, { devices: null });
      this.refused = this.code = null;
      (await this.known()).endCode();
      await this.close();
      if (!access) return;
      const tailnet = await readTailnet(this.run);
      if (tailnet instanceof Tailnet) await this.remove(tailnet, access);
    });
  };

  /** remove takes the address off the tailnet, unless something else is there now. */
  private async remove(tailnet: Tailnet, { origin, port }: DeviceAccess): Promise<void> {
    if (!tailnet.ours(portOf(origin), port)) return;
    await unserve(this.run, portOf(origin)).catch((e: Error) => {
      throw new Error(`no device gets in, but Tailscale still has port ${portOf(origin)}: ${e.message}`);
    });
  }

  /** NewDeviceCode is a code for one device. The one before it ends. */
  readonly NewDeviceCode = async (): Promise<PairingCode> => {
    const { on, missing, origin } = await this.PhoneAccess();
    if (!on || missing) throw new Error("no device can get in now");
    const { code, until } = (await this.known()).newCode();
    return (this.code = { code, until, link: `${origin}/#code=${code}` });
  };

  /** RevokeDevice takes a device away at once. */
  readonly RevokeDevice = async (id: string): Promise<void> => {
    if (this.server) await this.server.revoke(id);
    else await (await this.known()).revoke(id);
  };
}

/** free is the first port that the app offers and nothing has. */
async function free(tailnet: Tailnet): Promise<number> {
  for (const port of offered) if (!tailnet.funnel(port) && !tailnet.served(port) && !(await tailnet.busy(port))) return port;
  throw new Error("no port is free for the app; take one yourself");
}
