// "Players' view": the GM's canvas shows the background the players see (useful with Scenery, which gives the GM
// a different picture). Client-side only; switching scene or toggling off restores the GM picture.
import { MOD } from "./lib.mjs";

export const state = { on: false, gmTexture: null };

/** the image players get for a scene: Scenery's player variation, else the scene's stored background */
export function playerImage(scene = canvas.scene) {
  const sc = scene?.flags?.scenery?.data;
  const v = sc?.variations?.[sc.activeVariationIndex ?? 0];
  const src = scene?._source;
  return v?.plBackground || src?.levels?.[0]?.background?.src || src?.background?.src || null;
}
export async function setPlayersView(on) {
  const bg = canvas?.primary?.background;
  if (!bg) return false;
  if (on) {
    const img = playerImage();
    if (!img) { ui.notifications.warn("This scene has no background."); return false; }
    state.gmTexture ??= bg.texture;
    const tex = await foundry.canvas.loadTexture(img);
    if (tex) bg.texture = tex;
    state.on = true;
    ui.notifications.info("Players' view: you see the players' background (toggle again to go back).");
  } else {
    if (state.gmTexture && !state.gmTexture.destroyed) bg.texture = state.gmTexture;
    state.on = false; state.gmTexture = null;
  }
  ui.controls?.render?.();
  return true;
}
Hooks.on("canvasReady", () => { state.on = false; state.gmTexture = null; });
