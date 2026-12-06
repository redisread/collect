import { mount, signal } from "nsh";
import { PhotoAvatar } from "../PhotoAvatar";

// The cached profile mounts the editor before the fresh profile arrives.
function Profile() {
  const hasAvatar = signal(true);
  const editor = <PhotoAvatar hasAvatar={hasAvatar()} onSaved={(value) => hasAvatar.set(value)} />;
  queueMicrotask(() => hasAvatar.set(false));
  return editor;
}
mount(Profile);
