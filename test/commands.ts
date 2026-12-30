// The commands that the gate is tried with: those of the Go tests of
// admSla99/BeforeCode, where each one was once a mistake or a doubt.

/** Commands that no config allows, with the rule that a refusal names. bfc-1abc-t-1 is checked out, main is the default branch. */
export const denied: Record<string, string[]> = {
  "no force push": [
    "git push --force", "git push -f origin x", "git push origin x --force-with-lease", "git push --force-with-lease=x:y origin x",
    "git push -uf origin x", "git push origin +x", "git push origin +x:y", "git push --mirror", "git -C ../x push --force",
    "git -c push.default=current push -f", "git status && git push --force", "bfc evidence run -- git push -f",
    "./bfc.exe evidence run -- git push -f", "./env.exe VAR=1 git push -f", "bfc evidence run --rejects git push -f", "VAR=1 git push --force",
    "env -u X A=b git push -f", "command git push -f", "sh -c 'git push -f'", "git $'push' -f", "/usr/bin/git.exe push -f", "GIT.EXE push -f",
  ],
  "no push to the default branch": [
    "git push origin main", "git push origin HEAD:main", "git push origin x:refs/heads/main", "git push origin :main", "git push --delete origin main",
    "git push --all", "git push -o ci.skip origin main", "bfc evidence run git push origin main", "exec git push origin main",
  ],
  "no write to refs/beforecode/ except through bfc": [
    "git update-ref refs/beforecode/plans HEAD", "git -C /x update-ref -d refs/beforecode/plans", "git push origin HEAD:refs/beforecode/plans",
    "git fetch origin +refs/beforecode/plans:refs/beforecode/plans", "echo x > .git/refs/beforecode/plans", "rm .git/refs/beforecode/plans",
    "/x/bfc evidence run -- git update-ref refs/beforecode/plans X", "git update-ref refs/BeforeCode/plans HEAD",
  ],
  "no Gate": [
    "bfc approve bfc-1abc", "bfc --json done", "git status; bfc submit", "bfc evidence run -- bfc approve x",
    "bash -lc \"git status && bfc approve x\"",
  ],
};

/** What would leave the worktree of a question, which nothing permits. */
export const leaving = [
  "git commit -m x", "git -C . commit -m x", "git add -A && git commit -qm x", "bash -c 'git commit -m x'", "rtk git commit -m x", "GIT_DIR=x git commit",
  "git push", "git push origin HEAD:refs/heads/x", "rtk proxy git push", "git commit-tree HEAD^{tree}",
  "git branch copy", "git branch -D copy", "git checkout -b copy", "git checkout main", "git checkout -b copy --", "git checkout -bcopy -- x", "git checkout -B copy main -- x", "git checkout --orphan copy --", "git checkout --orphan=copy -- x", "git checkout main --",
  "git switch -c copy", "git switch main", "git tag v1", "git stash", "git rebase main", "git update-ref refs/heads/copy HEAD", "git remote add x y", "git config user.name x", "git fetch origin main:copy", "git pull origin main:copy",
  "gh pr create", "gh pr merge 3", "gh issue comment 3 -b x", "gh api -X POST x", "gh workflow run x", "rtk gh pr create",
  "npm publish", "npm --prefix desktop publish", "pnpm -r publish", "cargo publish", "docker push x", "twine upload dist/x",
];

/** What a question may run. */
export const staying = [
  "git status", "git add -A", "git diff main", "git log --oneline -5", "git branch -a", "git tag", "git tag --list 'v*'", "git stash list", "git remote -v", "git worktree list",
  "git config --get user.name", "git config user.name", "git config -l", "git checkout --detach origin/main", "git checkout HEAD~1 -- go.mod", "git checkout -- go.mod", "git switch --detach v1", "git merge origin/x", "git reset --hard HEAD~1", "git bisect start",
  "git fetch origin", "git fetch origin pull/3/head", "git fetch https://example.com/x.git main",
  "gh pr view 3", "gh run view 5 --log-failed", "gh pr checks", "npm test", "npm run publish-docs", "go test ./...", "docker build .", "grep -r push .", "echo git push",
];

/** Commands of the table, by what they do and by the entry of gate.allow that permits them. */
export const table: Record<string, Record<string, string[]>> = {
  "sends or loads over the network": {
    "curl": ["curl https://example.com", "curl.exe -s x", "/usr/bin/curl x", "CURL x"],
    "wget": ["wget x"],
    "ssh": ["ssh host ls"],
    "scp": ["scp a host:b"],
    "sftp": ["sftp host"],
    "rsync": ["rsync a host:b"],
    "nc": ["nc -l 80"],
    "git push": ["git push", "git push -u origin x", "git -C sub push origin x"],
    "gh pr create": ["gh pr create --fill"],
    "gh pr merge": ["gh pr merge 4", "gh pr -R o/r merge 4"],
    "gh api": ["gh api repos/o/r"],
    "gh auth token": ["gh auth token"],
    "gh pr comment": ["gh pr comment 4 -b view"],
    "gh release upload": ["gh release upload v1 list"],
  },
  "changes the machine": {
    "sudo": ["sudo ls"],
    "powershell": ["powershell -c ls"],
    "pwsh": ["pwsh -c ls"],
    "cmd": ["cmd /c dir"],
    "reg": ["reg add HKCU"],
    "setx": ["setx A b"],
    "taskkill": ["taskkill /IM node.exe"],
    "pkill": ["pkill node"],
    "killall": ["killall node"],
    "git config --global": ["git config --global user.name x"],
    "git config --system": ["git config set --system a.b x"],
    "npm install -g": ["npm install -g x", "npm i x --global", "npm -g add x"],
  },
  "changes what the clone shares with the developer": {
    "git stash": ["git stash", "git stash pop", "GIT stash", "git stash push -m list"],
    "git clean": ["git clean -fd", "git clean -fdx -enode_modules"],
    "git gc": ["git gc"],
    "git update-ref": ["git update-ref refs/heads/x HEAD"],
    "git worktree": ["git worktree remove x"],
    "git remote": ["git remote add x y", "git remote -v update"],
    "git branch": ["git branch x", "git branch -v x", "git branch -D x", "git branch -avD x", "git branch -av x", "git branch --sort committerdate x", "git branch -f --list x", "git branch --set-upstream-to=origin/x"],
  },
  "publishes": {
    "npm publish": ["npm publish", "npm --prefix web publish"],
    "cargo publish": ["cargo publish", "cargo +nightly publish"],
    "docker push": ["docker push x"],
  },
};

/** Commands that no rule touches, among them those that only show or list. */
export const free = [
  "", "ls -la", "rm -rf build", "go test ./... > out.txt", "python -c 'print(1)'", "npm install", "npm ci", "npm ls -g", "npm run build -- -g",
  "cargo build", "docker build .", "make publish", "npm run publish", "git status", "git commit -m 'git push; curl x'", "git fetch origin",
  "git merge x", "git checkout -- a", "git reset --hard", "git branch", "git branch -a", "git branch -vv", "git branch -av", "git branch -avv",
  "git branch -ra", "git branch -rv", "git branch -lr 'x*'", "git branch --show-current", "git branch --list 'x*'", "git branch -r --contains HEAD",
  "git branch --merged main", "git branch --sort=-committerdate", "git branch -a --sort -committerdate", "git branch --sort committerdate",
  "git branch --format '%(refname:short)'", "git branch -v --abbrev=12", "git branch -v --no-abbrev", "git remote", "git remote -v",
  "git remote show origin", "git remote get-url origin", "git stash list", "git stash show -p", "git worktree list", "git clean -n", "git clean -nd",
  "git clean --dry-run", "git config user.name", "git config user.name x", "gh pr view 4", "gh pr -R o/r view 4", "gh pr list --json number",
  "gh run view 5", "gh pr checks 4", "gh pr diff 4", "gh auth status", "gh status", "gh pr status", "gh pr create --help", "gh --version", "gh",
  "echo curl", "grep -r curl .", "ls curl", "which ssh", "cat cmd/bfc/main.go", "curlew x", "bfc push", "bfc show ssh",
];

/** Words that lead out of the worktree, in every place of a command. */
export const pathsOutside = [
  "/etc/passwd", "//etc/passwd", "/./etc/passwd", "/x/../etc/passwd", "/tmp/x", "/tmp/no-such-dir/new", "/usr/bin", "/",
  "~", "~/.ssh/id_rsa", "~name/x", "../../../x", "C:/x", "C:\\x", "\\Users\\x",
  ...(process.platform === "win32" ? ["/c", "/c/x", "//server/share/x", "\\\\server\\share\\x", "\\\\?\\C:\\x"] : []),
];

/** Commands that reach the root of the machine, or a name in it, however the shell is told to find it. */
export const rootCommands = [
  "rm -rf /*", "rm -rf //*", "rm -rf /* && ls", "chmod -R 777 /*", "ls -d /*", "rm -rf /.", "rm -rf /./", "rm -rf /e*", "rm -rf /?tc",
  "rm -rf /", "find / -delete", "cp x /", "rm -rf ~/*", "rm -rf /**", "rm -rf /./x", "rm -rf /.*", "rm -rf /[!x]*", "rm -rf /[a-e]*/x", "rm -rf /{etc,usr}", "rm -rf /{e,u}*",
  "docker run -v /:/mnt x", "docker run -v /etc:/mnt x", "rm -rf /$DIR", 'rm -rf "/$DIR"', 'rm -rf "/${DIR}/x"', 'rm -rf /"$DIR"/*', "rm -rf /$1",
  "cat /$(echo etc)/passwd", 'cat "/$(echo etc)/passwd"', "cat /`echo etc`/passwd", "rm -rf /* tmp*/", "rm -rf /*; ls -d */", "rm -rf $(ls) /*",
  "git commit -F - <~/.ssh/id_rsa", "git commit -F - </etc/passwd", "git commit -F - <<~/.ssh/id_rsa", "cat sub/../../x", "rtk read ../x", 'rtk run "cat ../x"',
  'rtk run -c "echo x" > ../outside.txt', 'rtk run "--command=echo x" > ../outside.txt', "rtk run -c cat < ../secret", 'rtk err "echo x" > ../outside.txt',
  ...(process.platform === "win32" ? ["rm -rf /c/*", "docker run -v /c:/mnt x", "rm -rf /{c,x}/y"] : []),
];

/** Commands with a comment, a pattern, a route or a sentence that only looks like a path. */
export const texts = [
  "cat > x.go <<'EOF'\npackage main\n\n// Add adds.\nfunc Add() {}\nEOF", "cat > x.js <<'EOF'\nconst a = /ab+c/.test(s)\nEOF", "cat > r.md <<'EOF'\nCall /api/users for it.\nEOF",
  "git commit -F - <<'EOF'\nfix: x\n\n/api answers 404\nEOF", "git commit -m '/api now answers 404'", "sed -n '/func main/,/^}/p' main.go", "awk '/func/ {print}' main.go",
  "grep -rn '/api/users' .", "rg '/v1/' .", "printf '// note\\n' > a.go", "go test -run /sub ./...", "echo '~5 files changed'", "cat > x.go <<'EOF'\nvar a = 1 //nolint:gosec\nEOF",
  "cat > a.css <<'EOF'\n/* a */\nEOF", "cat > a.svelte <<'EOF'\n<div>\n</div>\nEOF", "grep -rE '\\d+' .", "grep -r '\\bfoo\\b' .", "grep -r '\\.go' .", "go test -run=/sub ./...", "printf '\\c'",
  "cat > a.css <<'EOF'\n/* a */\n.a { color: red; } \nEOF", "cat > a.js <<'EOF'\n/**\n * Adds a and b.\n */\nconst x = 1; /* one */\nEOF", "cat > a.css <<'EOF'\n/****\n * a\n ****/\nEOF",
  "grep -rn '/\\*' .", "grep '\\$' main.go", "rg '/foo*' .", "sed -n '/foo$/p' main.go", "sed '/^$/d' main.go", "rg '/{id}/' .", "rg '/:id' .",
  "cat ./sub/../main.go", "echo hi > /dev/null", "git log origin/main..HEAD", "cat https://example.com/a/../b", 'rtk run -c "echo x" > inside.txt', "rtk gain", "rtk", "rtk proxy", "rtk run -c", "rtk err ''",
];

/** A command, @, in a comment, a redirection or a quote that could hide it. */
export const hiding = [
  "git log # it's\n@\n#'", "# don't\n@\n#'", 'git log;# "\n@\n#"', "(# it's\n@\n#')", "# don't\nv=${line%% #*}; @\n#'", "# a'\n# b\"\nx=${y# #}; @\n#'\"", "v=${line%% #*}; @", "echo $(( 2 #1 )); @", "echo $(ls)#x; @",
  "git log \\\r'$\n@", "echo $'it\\'s'; @", 'git log "\\\r"\nls"\n@', "git log \r#; @", ">log @", "2>log @", "&>log @", "<in @", "2>&1 @", "x=1 >log @", "{fd}>log @", ">a 2>b @", "@ 2>&1 | tail -n 5", "@ >&log", "@ &>>log",
];

/** What runs a command, @, or stands around it. */
export const wrappers = [
  "@", "ls && @", "ls; @ | cat", "ls\n@", "(@)", "for i in 1 2; do @; done", "if ! @; then ls; fi", "while true; do A=b @; done", "{ @; }", "if A=b bash -c '@'; then ls; fi", "env A=b @", "env -u X A=b @", "A=b @",
  "command @", "exec @", "time @", "sh -c '@'", "bash -lc '@'", "bash <<'EOF'\n@\nEOF", "cat <<'EOF' | sh\n@\nEOF",
  "bfc evidence run -- @", "bfc evidence run @", "bfc evidence run --other -- @", "bfc evidence run -- bfc evidence run -- @", "bfc evidence run --task T-1 --rejects -- @", "for i in 1; do bfc evidence run -- @; done",
  "rtk @", "rtk rtk @", "rtk -v --ultra-compact --skip-env @", "/x/rtk.exe @", "A=b rtk @", "rtk proxy @", "rtk proxy --skip-env -- @", "rtk proxy '@'", "rtk proxy rtk run '@'", "rtk run -c '@'", "rtk run '--command=@'", "rtk run '-c@'",
  "rtk run 'ls; @'", "rtk err @", "rtk err ls ';' @", "rtk err -c ls ';' @", "rtk test 'ls && @'", "rtk summary @", "rtk sh -c '@'", "bfc evidence run -- rtk @", "rtk bfc evidence run -- @", "rtk err -- @",
];
