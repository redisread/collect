import { cleanup, Image, OffscreenCanvas, Picker, signal, Text, View } from "nsh";
import { Slider } from "nsh/base";
import { Action } from "./Action";
import { accent, divider, foreground } from "./appearance";

export function AvatarCrop(props: { onPreview: (png: Blob | null) => void }) {
  const source = signal<{ url: string; width: number; height: number } | null>(null);
  const position = signal(50);
  const error = signal("");
  let revision = 0;
  let alive = true;
  function clearImage() {
    revision++;
    const image = source();
    source.set(null);
    if (image) URL.revokeObjectURL(image.url);
    props.onPreview(null);
  }
  cleanup(() => { alive = false; clearImage(); });

  async function render(value: number) {
    const image = source();
    if (!image) return;
    const ticket = ++revision;
    try {
      const canvas = new OffscreenCanvas(512, 512);
      const side = Math.min(image.width, image.height);
      canvas.getContext("2d").drawImage(image.url, (image.width - side) * value / 100,
        (image.height - side) * value / 100, side, side, 0, 0, 512, 512);
      const png = await canvas.convertToBlob({ type: "image/png", scale: 1 });
      if (ticket === revision) { error.set(""); props.onPreview(png); }
    } catch { if (ticket === revision) error.set("无法裁剪头像，请重新选择图片"); }
  }

  async function pick() {
    const invalid = "请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片";
    let url = "";
    let ticket = revision;
    try {
      const [picked] = await Picker.pickFiles({ filters: [{ name: "头像图片", extensions: ["png", "jpg", "jpeg", "webp"] }], maxSize: 10 * 1024 * 1024 });
      if (!alive || !picked) return;
      clearImage(); ticket = revision; error.set("");
      if (!picked.file || !["image/png", "image/jpeg", "image/webp"].includes(picked.type)) throw new Error();
      url = URL.createObjectURL(picked.file);
      const { width, height } = await Image.getSize(url);
      if (!alive || ticket !== revision) return;
      source.set({ url, width, height }); url = "";
      position.set(50);
      await render(50);
    } catch { if (alive && ticket === revision) error.set(invalid); }
    finally { if (url) URL.revokeObjectURL(url); }
  }

  return <View style={{ gap: 8 }}>
    <Action label="选择头像" onPress={pick} />
    <If when={!!source()}>
      <Image accessibilityLabel="正方形裁剪预览" src={source()?.url ?? ""} style={{ width: 112, height: 112, objectFit: "cover", objectPosition: `${position()}% ${position()}%` }} />
      <Text style={{ color: foreground() }}>裁剪位置</Text>
      <Slider accessibilityLabel="裁剪位置" value={position()} min={0} max={100} step={1}
        trackStyle={{ height: 44, paddingHorizontal: 10, justifyContent: "center" }} indicatorStyle={{ height: 4, borderRadius: 2, backgroundColor: divider() }}
        rangeStyle={{ backgroundColor: accent() }} thumbStyle={{ width: 20, height: 20, borderRadius: 10, backgroundColor: accent() }} thumbClass="focus-visible:outline-2 focus-visible:outline-offset-2"
        onChange={({ value }) => { if (typeof value === "number") { revision++; position.set(value); props.onPreview(null); } }}
        onChangeEnd={({ value }) => { if (typeof value === "number") void render(value); }} />
    </If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text></If>
  </View>;
}
