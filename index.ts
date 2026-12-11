import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerLoop } from './controller.mjs';

export default function loop(pi: ExtensionAPI) {
  registerLoop(pi);
}
