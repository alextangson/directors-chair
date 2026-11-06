/** 无损工作副本的画面身份：逐包内容、时间戳与解码参数必须全相同，容器 / 旋转元数据可不同。 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { runProcess } from "../../video/proc.js";

export type VideoIdentityProbe = (file: string) => Promise<string | null>;
const cache = new Map<string, { key: string; digest: string }>();
const pending = new Map<string, Promise<string | null>>();
const MAX_ENTRIES = 128;

const fileKey = async (file: string) => {
  const s = await fs.stat(file);
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
};

async function probe(file: string, key: string): Promise<string | null> {
  const hash = crypto.createHash("sha256");
  let packets = 0, streams = 0, valid = true;
  const r = await runProcess({
    command: "ffprobe",
    args: ["-v", "error", "-select_streams", "v:0", "-show_packets", "-show_streams", "-show_data_hash", "sha256",
      "-show_entries", "packet=pts_time,dts_time,duration_time,size,data_hash:packet_side_data=:stream=codec_name,profile,width,height,pix_fmt,extradata_hash:stream_tags=:stream_disposition=:stream_side_data=",
      "-of", "compact", file],
    timeoutMs: 120_000,
    niceness: 10,
    onStdoutLine: (line) => {
      if (line.startsWith("packet|")) {
        packets++;
        if (!["pts_time", "dts_time", "duration_time"].every((k) => new RegExp(`\\|${k}=-?\\d+\\.\\d+(?:\\||$)`).test(line)) || !/\|data_hash=SHA256:[a-f0-9]{64}(?:\||$)/.test(line)) valid = false;
      } else if (line.startsWith("stream|")) {
        streams++;
        if (!/\|codec_name=[^|]+/.test(line) || !/\|width=\d+/.test(line) || !/\|height=\d+/.test(line)) valid = false;
      } else valid = false;
      hash.update(line + "\n");
    },
  });
  if (r.code !== 0 || r.timedOut || r.aborted || r.spawnError || r.stderr.trim() || !valid || !packets || streams !== 1 || await fileKey(file) !== key) return null;
  const digest = hash.digest("hex");
  cache.delete(file);
  cache.set(file, { key, digest });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return digest;
}

/** 按文件元数据缓存，失败不缓存；边写边读或探针失败时不能证明同源。 */
export const probeVideoIdentity: VideoIdentityProbe = async (file) => {
  try {
    const key = await fileKey(file);
    const hit = cache.get(file);
    if (hit?.key === key) return hit.digest;
    const id = `${file}\0${key}`;
    let job = pending.get(id);
    if (!job) {
      job = probe(file, key).finally(() => pending.delete(id));
      pending.set(id, job);
    }
    return await job;
  } catch { return null; }
};
