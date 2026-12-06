import { cleanup, host, mount, signal } from "nsh";
import { PhotoAvatar } from "../PhotoAvatar";

// The cached profile mounts the editor before the fresh profile arrives.
function Profile() {
  const hasAvatar = signal(true);
  const editor = <PhotoAvatar hasAvatar={hasAvatar()} onSaved={(value) => hasAvatar.set(value)} />;
  const removeCachedAvatar = () => hasAvatar.set(false);
  if (host.params.waitForRefresh) cleanup(host.on("profileRemoved", removeCachedAvatar));
  else queueMicrotask(removeCachedAvatar);
  return editor;
}
mount(Profile);
