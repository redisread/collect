import {
  cleanup,
  effect,
  host,
  Image,
  OffscreenCanvas,
  Picker,
  signal,
  Text,
  View,
} from "nsh";
import { Slider } from "nsh/base";
import { Action } from "../client/Action";
import { accent, divider, foreground } from "../client/appearance";

type Photo = { url: string; width: number; height: number };

export function PhotoAvatar(props: {
  hasAvatar: boolean;
  onSaved: (exists: boolean) => void;
}) {
  const existing = signal("");
  const draft = signal<Photo | null>(null);
  const position = signal(50);
  const busy = signal(false);
  const message = signal("");
  const previewFailed = signal(false);
  const feedback = () => message() || (previewFailed() ? "无法加载头像预览" : "");
  let alive = true;
  let revision = 0;
  function clearDraft() {
    if (draft()) URL.revokeObjectURL(draft()!.url);
    draft.set(null);
  }
  cleanup(() => {
    alive = false;
    revision++;
    clearDraft();
  });
  effect(() => {
    const ticket = ++revision;
    previewFailed.set(false);
    if (!props.hasAvatar) {
      existing.set("");
      return;
    }
    void host.call<string>("settings", { operation: "avatarRead" }).then(
      (url) => {
        if (alive && revision === ticket) existing.set(url);
      },
      () => {
        if (alive && revision === ticket) previewFailed.set(true);
      },
    );
  });
  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    previewFailed.set(false);
    message.set("");
    try {
      await action();
    } catch (e) {
      if (alive) message.set(e instanceof Error ? e.message : "头像操作失败");
    } finally {
      if (alive) busy.set(false);
    }
  }
  async function choose() {
    const [image] = await Picker.pickImages({
      multiple: false,
      maxDimension: 512,
      format: "compatible",
    });
    if (!alive || !image) return;
    if (
      image.file.size > 10 * 1024 * 1024 ||
      !image.size.width ||
      !image.size.height
    )
      throw new Error("请选择有效的图片");
    const url = URL.createObjectURL(image.file);
    clearDraft();
    position.set(50);
    draft.set({ url, ...image.size });
  }
  async function save() {
    const image = draft();
    if (!image) return;
    const side = Math.min(image.width, image.height);
    const size = Math.min(480, side);
    const canvas = new OffscreenCanvas(size, size);
    const shift = position() / 100;
    canvas
      .getContext("2d")
      .drawImage(
        image.url,
        Math.floor((image.width - side) * shift),
        Math.floor((image.height - side) * shift),
        side,
        side,
        0,
        0,
        size,
        size,
      );
    const png = await canvas.convertToBlob({ type: "image/png", scale: 1 });
    if (!alive) return;
    if (png.size > 1048576) throw new Error("头像不能超过 1 MB");
    const bytes = new Uint8Array(await png.arrayBuffer());
    let encoded = "";
    // Chunks divisible by three can be encoded separately with padding only at the end.
    for (let i = 0; i < bytes.length; i += 12288)
      encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 12288)));
    if (!alive) return;
    await host.call("settings", { operation: "avatarSave", value: encoded });
    if (!alive) return;
    revision++;
    existing.set("data:image/png;base64," + encoded);
    props.onSaved(true);
    clearDraft();
    message.set("头像已更新");
  }
  async function remove() {
    await host.call("settings", { operation: "avatarRemove" });
    if (!alive) return;
    revision++;
    existing.set("");
    props.onSaved(false);
    clearDraft();
    message.set("头像已移除");
  }
  return (
    <View style={{ gap: 8 }}>
      <If when={!!existing() && !draft()}>
        <Image
          accessibilityLabel="当前头像"
          src={existing()}
          style={{ width: 96, height: 96, borderRadius: 48 }}
        />
      </If>
      <Action
        label="选择头像"
        disabled={busy()}
        onPress={() => void run(choose)}
      />
      <If when={!!draft()}>
        <Image
          accessibilityLabel="正方形裁剪预览"
          src={draft()?.url ?? ""}
          style={{
            width: 128,
            height: 128,
            objectFit: "cover",
            objectPosition: `${position()}% ${position()}%`,
          }}
        />
        <Text style={{ color: foreground() }}>裁剪位置</Text>
        <Slider
          accessibilityLabel="裁剪位置"
          value={position()}
          min={0}
          max={100}
          step={1}
          disabled={busy()}
          trackStyle={{
            height: 44,
            justifyContent: "center",
            paddingHorizontal: 10,
          }}
          indicatorStyle={{ height: 4, backgroundColor: divider() }}
          rangeStyle={{ backgroundColor: accent() }}
          thumbStyle={{
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: accent(),
          }}
          onChange={({ value }) => {
            if (typeof value === "number") position.set(value);
          }}
        />
        <Action
          label="保存头像"
          disabled={busy()}
          onPress={() => void run(save)}
        />
        <Action label="取消裁剪" disabled={busy()} onPress={clearDraft} />
      </If>
      <If when={props.hasAvatar}>
        <Action
          label="移除头像"
          disabled={busy()}
          onPress={() => void run(remove)}
        />
      </If>
      <If when={!!feedback()}>
        <Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>
          {feedback()}
        </Text>
      </If>
    </View>
  );
}
