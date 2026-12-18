import type { Json } from "./snapshot-types.js";

// Schema 72 stores the active controls in three groups. Accept only the subset
// verified against the Desktop viewer. Preserve other item fields for cover-rules.
const placement = ["left", "top", "width", "height"];
const geometry = [...placement, "rotation"];
const blending = ["opacity", "blendingMode", "borderRadius"];
const flat = [...geometry, ...blending, "cropTop", "cropLeft", "cropRight", "cropBottom"];
const record = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function controls(group: Json, keys: string[]): Json {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(group, key)).map((key) => [key, group[key]]));
}

export function visual72(it: Json): Json | string | null {
  if (it.enabled === false) return null;
  if (it.enabled !== undefined && it.enabled !== true) return "条目启用状态无法识别";
  const { transform, crop, composite, ...rest } = it;
  delete rest.enabled;
  if (flat.some((key) => Object.hasOwn(rest, key))) return "新旧画面字段并存，无法确认生效的布局";
  if (!record(transform) || !record(crop) || !record(composite)) return "位置 / 裁切 / 合成设置不完整";
  for (const [block, value, allowed] of [["transform", transform, geometry], ["composite", composite, blending]] as const) {
    const extra = Object.keys(value).find((key) => key !== "enabled" && !allowed.includes(key));
    if (extra) return block + " 有未核实的属性 " + extra;
    if (value.enabled !== undefined && value.enabled !== true) return block + " 的启用状态未核实";
  }
  if (crop.enabled !== false || Object.keys(crop).some((key) => key !== "enabled")) return "尚未核实的裁切设置";
  if (!placement.every((key) => finite(transform[key])) || Number(transform.width) <= 0 || Number(transform.height) <= 0)
    return "位置或尺寸无效";
  if (composite.opacity !== undefined && (!finite(composite.opacity) || composite.opacity < 0 || composite.opacity > 1))
    return "不透明度无效";
  for (const fade of [it.fadeInDurationFrames, it.fadeOutDurationFrames]) {
    if (fade !== undefined && (!finite(fade) || !Number.isSafeInteger(fade) || fade < 0)) return "淡入淡出时长无效";
  }
  return { ...rest, ...controls(transform, geometry), ...controls(composite, blending) };
}
