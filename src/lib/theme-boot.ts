import {
  FAMILY_STORAGE_KEY,
  MODE_STORAGE_KEY,
  THEME_FAMILIES,
} from "@/lib/theme-preferences";

/**
 * Inline head script: puts the stored theme on <html> before first paint.
 * next-themes owns light, dark and system; this adds the family beside them,
 * and the class itself for a page whose storage is blocked, where next-themes
 * sets none.
 *
 * A device without a stored mode takes both parts once from the key earlier
 * versions used ("theme"), which is never written: a tab still running such a
 * version keeps it. The mode is written last, so an interrupted first run
 * starts over. Keep it ES5 and small: it is in every page.
 */
export function themeBootScript(): string {
  return `(function(){var d=document.documentElement,m,f,o;try{var s=localStorage;m=s.getItem("${MODE_STORAGE_KEY}");f=s.getItem("${FAMILY_STORAGE_KEY}");if(!/^(light|dark|system)$/.test(m)){o=/^(?:(miku|spiderman)-)?(light|dark)$/.exec(s.getItem("theme"))||[];m=o[2]||"system";f=o[1]||"default";s.setItem("${FAMILY_STORAGE_KEY}",f);s.setItem("${MODE_STORAGE_KEY}",m)}}catch(e){}if(${JSON.stringify(THEME_FAMILIES)}.indexOf(f)>0)d.setAttribute("data-theme-family",f);d.classList.add(m==="light"||m==="dark"?m:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")})()`;
}
