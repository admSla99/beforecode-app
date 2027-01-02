import { useMemo } from "react";
import qrcode from "qrcode-generator";

/** QrCode shows text for the camera of a phone: always dark on white, with the white edge that a camera needs. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const code = qrcode(0, "M"); // as small as the text allows
    code.addData(text);
    code.make();
    const size = code.getModuleCount();
    let path = "";
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    return { size, path };
  }, [text]);
  return (
    <svg role="img" aria-label={label} className="w-full max-w-56 rounded-lg" viewBox={`-4 -4 ${size + 8} ${size + 8}`} shapeRendering="crispEdges">
      <rect x="-4" y="-4" width={size + 8} height={size + 8} className="fill-qr-background" />
      <path d={path} className="fill-qr" />
    </svg>
  );
}
