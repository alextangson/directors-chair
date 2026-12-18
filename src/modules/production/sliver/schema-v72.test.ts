import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildSnapshot, readTimeline, setChatcutDeps } from "./chatcut-read.js";
import { detectSlivers } from "./detect.js";
import { SUPPORTED_SCHEMAS, type Json, type Snapshot, type SnapshotAsset } from "./snapshot-types.js";

// Anonymized layout of a v72 export: separate captions, video on three layers.
const shape = { width: 1920, height: 1080, left: 0, top: 0 };
const clip = (id: string, trackId: string, assetId: string, startFrame: number, durationFrames: number, patch: Json = {}) =>
  ({ id, trackId, assetId, type: "video", startFrame, durationFrames, sourceIn: 0, keepAspectRatio: true, transform: shape, crop: { enabled: false }, composite: {}, fadeInDurationFrames: 0, fadeOutDurationFrames: 0, ...patch });
const assets: Record<string, SnapshotAsset> = {
  raw: { id: "raw", type: "video", path: "/raw.mp4", pix_fmt: "yuv420p10le" },
  insert: { id: "insert", type: "video", path: "/insert.mp4", pix_fmt: "yuv420p" },
};
const timeline = (patch: Json = {}, other: Json = {}): Json => ({
  id: "t", durationFrames: 120, compositionWidth: 1920, compositionHeight: 1080, captionSettings: {}, markers: [],
  tracks: ["a","b","c"].map((id, order) => ({ id, order, type: "video", hidden: false, locked: false, muted: false, name: null })),
  relations: [{ id: "link", itemIds: ["base", "audio"], kind: "media-link" }],
  videoItems: [
    clip("base", "a", "raw", 0, 120, { transform: { width: 2288, height: 1287, left: -184, top: -140 } }),
    clip("left", "b", "insert", 0, 35), clip("right", "b", "insert", 35, 85),
    clip("over", "c", "raw", 35, 5, patch),
  ], ...other,
});
function run(tl: Json, sourceAssets = assets) {
  const snap: Snapshot = { schemaVersion: 72, project_id: "p", timeline_id: "t", timeline: tl, assets: sourceAssets };
  return detectSlivers({ snap, fps: { num: 30000, den: 1001 }, cutFrames: 120, aroll: { facts: [{ id: "f", label: "真人", paths: ["/raw.mp4"] }] } });
}
function window(patch: Json, gap = 5) {
  return timeline({}, { videoItems: [clip("a", "a", "raw", 0, 120), clip("left", "b", "insert", 0, 35),
    clip("window", "b", "insert", 35, gap, patch), clip("right", "b", "insert", 35 + gap, 85 - gap)] });
}
describe("ChatCut 72 nested controls", () => {
  it("resolves the metadata IDs, includes only referenced media, and rejects ambiguous or unsafe bindings", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "sliver-v72-"));
    const dir = path.join(root, "p", "project.chatcutproject");
    await fs.mkdir(dir, { recursive: true });
    const put = (name: string, value: unknown) => fs.writeFile(path.join(dir, name), JSON.stringify(value));
    const probed: string[] = [];
    setChatcutDeps({ projectsRoot: () => root, media: async (file) => { probed.push(file); return { pix_fmt: "yuv420p" }; } });
    try {
      await put("tl.json", timeline());
      await put("source-metadata.json", assets.raw);
      await put("another-name.json", assets.insert);
      await put("unused.json", { id: "unused", type: "video", path: "/unused.mp4" });
      const source = { resourcePath: "source-metadata.json" };
      const insert = { resourcePath: "another-name.json" };
      async function load(entries: Json[]) {
        await put("project.json", { schemaVersion: 72, projectId: "p", timelines: [{ resourcePath: "tl.json" }],
          videoAssets: entries, captionsAssets: [{ resourcePath: "unused-caption.json" }] });
        const live = await readTimeline("p", "t");
        if (!live.ok) throw new Error(live.reason);
        return buildSnapshot(live.value, "p");
      }
      const result = await load([source, insert, { resourcePath: "unused.json" }]);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      expect(probed).toEqual(["/raw.mp4", "/insert.mp4"]);
      expect(run(result.value.timeline, result.value.assets)).toMatchObject({ status: "slivers", slivers: [{ frames: 5 }] });
      expect((await load([source, source])).ok).toBe(false);
      expect((await load([{ ...source, id: "other" }])).ok).toBe(false);
      expect((await load([{ resourcePath: "../outside.json" }])).ok).toBe(false);
      const missing = await load([insert]);
      expect(missing.ok && run(missing.value.timeline, missing.value.assets).status).toBe("unchecked");
    } finally {
      setChatcutDeps(null);
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  it("recognizes exactly the verified version and a foreground A-roll insert", () => {
    expect(SUPPORTED_SCHEMAS.has(72)).toBe(true);
    for (const v of [41, 71, 73]) expect(SUPPORTED_SCHEMAS.has(v)).toBe(false);
    expect(run(timeline())).toMatchObject({ status: "slivers", slivers: [{ start_frame: 35, end_frame: 40, frames: 5 }] });
    expect(run(timeline({ enabled: false }))).toMatchObject({ status: "clean" });
  });
  it("detects one-frame flashes at 29.97 fps and honors fades, opacity, off-canvas frames and disabled clips", () => {
    expect(run(window({})).status).toBe("clean");
    for (const patch of [{ composite: { opacity: 0.6 } }, { transform: { ...shape, left: 20 } }, { enabled: false }]) {
      expect(run(window(patch, 1))).toMatchObject({ status: "slivers", slivers: [{ frames: 1 }] });
    }
    expect(run(window({ fadeInDurationFrames: 2 }))).toMatchObject({ status: "slivers", slivers: [{ frames: 2 }] });
    expect(run(window({ composite: { opacity: 0.1 } }, 29)).status).toBe("slivers");
    expect(run(window({ composite: { opacity: 0.1 } }, 30)).status).toBe("clean");
  });
  it("does not infer coverage from unknown or contradictory controls", () => {
    for (const patch of [{ crop: { enabled: true, left: 0.1 } }, { crop: null }, { opacity: 1 }, { composite: { newMask: {} } },
      { composite: { enabled: false } }, { composite: { opacity: 2 } }, { transform: { ...shape, enabled: false } },
      { transform: { ...shape, future: 2 } }, { transform: { ...shape, width: "1920" } }, { enabled: "false" }, { fadeOutDurationFrames: -1 }]) {
      expect(run(window(patch)).status, JSON.stringify(patch)).toBe("unchecked");
    }
    expect(run(timeline({}, { futureItems: [{ type: "new" }] })).status).toBe("unchecked");
  });
  it("does not mutate the snapshot or count translucent source pixels as cover", () => {
    const tl = window({});
    const before = JSON.stringify(tl);
    const partial = { ...assets, insert: { ...assets.insert, pix_fmt: "yuva420p" } };
    expect(run(tl, partial).status).toBe("clean"); // visible for the entire timeline
    expect(run(tl).status).toBe("clean");
    expect(JSON.stringify(tl)).toBe(before);
  });
});
