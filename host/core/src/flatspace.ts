import type { Disk } from "./sysinfo.ts";

export interface SpaceFile { dest: string; data: Uint8Array; kind: "vendor" | "data" }

/** Both partitions allocate whole blocks, which adds up over many small files. */
const BLOCK = 4096;
const blocks = (f: SpaceFile | undefined) => Math.ceil((f?.data.length ?? 0) / BLOCK) * BLOCK;

/** Peak extra bytes of an install and of the return to `previous` should the new version fail.
 *  Every file is written as a second copy and renamed over the old one, and `index` is deleted before
 *  the first write (flatinstall.ts, writeFlat). Removed mods remain until the new UI starts. */
function flatPeaks(files: readonly SpaceFile[], previous: readonly SpaceFile[], index: string, same: ReadonlySet<string>) {
  const old = new Map(previous.map((f) => [f.dest, f]));
  // Space freed by shrinking files is not counted on: `growth` only rises.
  const growth = { vendor: 0, data: 0 }, peak = { vendor: 0, data: 0 };
  const copy = (kind: SpaceFile["kind"], bytes: number) => { peak[kind] = Math.max(peak[kind], growth[kind] + bytes); };
  const grow = (f: SpaceFile) => { growth[f.kind] += Math.max(0, blocks(f) - blocks(old.get(f.dest))); };
  // A /vendor file is staged in /data first.
  const write = (f: SpaceFile) => { copy(f.kind, blocks(f)); if (f.kind === "vendor") copy("data", blocks(f)); };

  const todo = files.filter((f) => f.dest !== index && !same.has(f.dest));
  for (const kind of ["data", "vendor"] as const)
    for (const f of todo) if (f.kind === kind) { write(f); grow(f); }
  const newIndex = files.find((f) => f.dest === index);
  if (newIndex) write(newIndex);

  // The way back starts from everything written above. It writes every data file again, but only
  // the /vendor files that were replaced.
  const replaced = new Set(todo.map((f) => f.dest));
  for (const f of previous) if (f.kind === "data" || replaced.has(f.dest)) write(f);

  peak.data = Math.max(0, peak.data - blocks(old.get(index)));
  return peak;
}

/** Refuse an install that the free space cannot hold. `index`: the path of flat.index; `same`: the
 *  /vendor files that already are as wanted; `logBytes`: what the log may grow by meanwhile. */
export function checkFlatSpace(
  files: readonly SpaceFile[], previous: readonly SpaceFile[], index: string,
  disks: readonly Disk[], logBytes: number, log: (message: string) => void,
  same: ReadonlySet<string>,
): void {
  const peak = flatPeaks(files, previous, index, same);
  const required = { "/vendor": peak.vendor, "/data": peak.data + logBytes };
  for (const [mount, bytes] of Object.entries(required)) {
    if (!bytes) continue;
    const free = disks.find((d) => d.mount === mount)?.freeKb;
    if (free === undefined || !Number.isFinite(free)) {
      log(`warning: could not check free space on ${mount}`);
      continue;
    }
    const need = Math.ceil(bytes / 1024);
    if (free < need)
      throw new Error(`insufficient space on ${mount}: estimated ${need} KB needed, ${free} KB available. Free space and retry.`);
  }
}
