import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runProcess, type RunProcessOptions, type RunProcessResult } from "../../video/proc.js";
import { probeVideoIdentity } from "./video-identity.js";

vi.mock("../../video/proc.js", () => ({ runProcess: vi.fn() }));
const processMock = vi.mocked(runProcess);
const packet = (hash = "a") => `packet|pts_time=0.000000|dts_time=0.000000|duration_time=0.033333|size=100|data_hash=SHA256:${hash.repeat(64)}`;
const stream = "stream|codec_name=hevc|profile=Main|width=1080|height=1920|pix_fmt=yuv420p";
const result: RunProcessResult = { code: 0, signal: null, stdout: "", stderr: "", timedOut: false, aborted: false, durationMs: 1 };
let dir: string, file: string;

function output(lines: string[], extra: Partial<RunProcessResult> = {}) {
  processMock.mockImplementation(async (opts: RunProcessOptions) => {
    for (const line of lines) opts.onStdoutLine?.(line);
    return { ...result, ...extra };
  });
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "video-identity-"));
  file = path.join(dir, "source.mov");
  await fs.writeFile(file, "source");
  processMock.mockReset();
  output([packet(), stream]);
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("视频逐包身份", () => {
  it("同一份文件缓存探针，并发共享同一次读取", async () => {
    const [a, b] = await Promise.all([probeVideoIdentity(file), probeVideoIdentity(file)]);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(b).toBe(a);
    expect(await probeVideoIdentity(file)).toBe(a);
    expect(processMock).toHaveBeenCalledTimes(1);
  });

  it("文件替换后重新逐包读取，原来的结果失效", async () => {
    const a = await probeVideoIdentity(file);
    await fs.writeFile(file, "changed-source");
    output([packet("b"), stream]);
    expect(await probeVideoIdentity(file)).not.toBe(a);
    expect(processMock).toHaveBeenCalledTimes(2);
  });

  it("读取期间文件改变就不能证明身份", async () => {
    processMock.mockImplementation(async (opts) => {
      opts.onStdoutLine?.(packet());
      opts.onStdoutLine?.(stream);
      await fs.writeFile(file, "changed-during-read");
      return result;
    });
    expect(await probeVideoIdentity(file)).toBeNull();
  });

  it.each([
    { lines: [], extra: {} },
    { lines: [packet()], extra: {} },
    { lines: [packet().replace("pts_time=0.000000", "pts_time=N/A"), stream], extra: {} },
    { lines: [packet().replace("data_hash=SHA256:", "missing_hash="), stream], extra: {} },
    { lines: [packet(), stream], extra: { code: 1 } },
    { lines: [packet(), stream], extra: { stderr: "Invalid data found" } },
    { lines: [packet(), stream], extra: { timedOut: true } },
  ])("残缺输出或探针失败时不缓存成功（%#）", async ({ lines, extra }) => {
    output(lines, extra);
    expect(await probeVideoIdentity(file)).toBeNull();
    output([packet(), stream]);
    expect(await probeVideoIdentity(file)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("流式哈希包含环形输出缓冲区之外的早期视频包", async () => {
    const tail = Array.from({ length: 3000 }, () => packet());
    output([packet(), ...tail, stream]);
    const a = await probeVideoIdentity(file);
    const other = path.join(dir, "other.mov");
    await fs.writeFile(other, "other");
    output([packet("b"), ...tail, stream]);
    expect(await probeVideoIdentity(other)).not.toBe(a);
  });
});
