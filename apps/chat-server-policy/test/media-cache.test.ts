// The media cache's sweep (unset_chat_policy/media_cache.py evict) on this machine's python3, without Synapse: a file it
// cannot remove is skipped, and every other old file still goes.
import { expect, test } from "bun:test";

const MODULE = new URL("../unset_chat_policy/media_cache.py", import.meta.url).pathname;
const SCRIPT = `
import importlib.util, os, sys, tempfile, time
spec = importlib.util.spec_from_file_location("media_cache", sys.argv[1])
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)
root = tempfile.mkdtemp()
for name in ("a", "stuck", "z"):
    os.makedirs(os.path.join(root, name))
    with open(os.path.join(root, name, "file"), "w") as f:
        f.write(name)
old = time.time() - 2 * cache.MAX_AGE_S
for name in ("a", "stuck", "z"):
    os.utime(os.path.join(root, name, "file"), (old, old))
remove = os.remove
def refuse(path):
    if "stuck" in path:
        raise PermissionError(13, "Permission denied", path)
    remove(path)
os.remove = refuse
cache.evict(root, time.time() - cache.MAX_AGE_S)
print(sorted(name for name in ("a", "stuck", "z") if os.path.exists(os.path.join(root, name, "file"))))
`;

test("a file the sweep cannot remove does not stop it", () => {
  const run = Bun.spawnSync(["python3", "-I", "-c", SCRIPT, MODULE]);
  expect(run.stderr.toString()).toBe("media cache: could not remove a file: Permission denied\n");
  expect(run.stdout.toString().trim()).toBe("['stuck']");
});
