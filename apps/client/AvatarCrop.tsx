import { WebView } from "nsh";

// The Web player embeds this local editor in an isolated document. It sends only
// the rendered PNG back. The authenticated upload stays in the parent client.
const editor = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:16px system-ui;margin:4px}label,canvas{display:block;margin:8px 0}canvas{width:112px;height:112px}input{max-width:100%}[hidden]{display:none}</style>
<label>选择头像 <input type="file" accept="image/png,image/jpeg,image/webp"></label>
<section hidden><canvas width="512" height="512" aria-label="正方形裁剪预览"></canvas>
<label>裁剪位置 <input type="range" min="0" max="100" value="50"></label></section>
<p role="status"></p>
<script>
const file = document.querySelector('[type=file]'), slider = document.querySelector('[type=range]');
const section = document.querySelector('section'), canvas = document.querySelector('canvas'), status = document.querySelector('p');
let source, generation = 0;
function draw() {
  const side = Math.min(source.width, source.height), fraction = Number(slider.value) / 100;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, 512, 512);
  context.drawImage(source, (source.width-side)*fraction, (source.height-side)*fraction, side, side, 0, 0, 512, 512);
  window.nsh.postMessage(canvas.toDataURL('image/png'));
}
file.onchange = async () => {
  const selected = file.files[0];
  if (!selected) return;
  const ticket = ++generation;
  window.nsh.postMessage(''); section.hidden = true; status.textContent = '';
  source?.close(); source = null; file.value = '';
  try {
    if (selected.size > 10*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(selected.type)) throw Error();
    const next = await createImageBitmap(selected);
    if (ticket !== generation) { next.close(); return; }
    source = next; slider.value = '50'; section.hidden = false; draw();
  } catch { if (ticket === generation) status.textContent = '请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片'; }
};
slider.oninput = draw;
</script>`;

export function AvatarCrop(props: { onPreview: (png: string) => void }) {
  return <WebView html={editor}
    style={{ height: 220 }} onMessage={({ data }) => props.onPreview(data)} />;
}
