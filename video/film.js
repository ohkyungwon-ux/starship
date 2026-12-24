// The film's running order, shared by the picture (record_cine.js) and the sound (record_audio.js): the five chapters
// from launch to the second catch, each on its own timeline, with a title before the first and a card between them.
//   at(api, i) -> what frame i shows:
//     { ch, t }           chapter and time on its timeline
//     fade                0..1, how far the picture is faded to black
//     card, cardUp        text over the picture ([title, line] or null) and its opacity
//     playing             whether the chapter's clock runs (the sound falls back to the wind while it does not)
//     tail                the closing shot with every exposure shown
export const FPS = 30, ORDER = ['launch', 'staging', 'booster', 'entry', 'ship'];
export const TITLE = ['스타십 16차 비행', '사건 시각은 SpaceX 공개 시각표, 움직임은 연출입니다. 실제로는 2번 타워가 두 단을 모두 잡았습니다.'];
const OPEN = 4.5, CARD = 3.4, OUT = 0.8, IN = 0.8, TAIL = 3;    // seconds: title, card, fade to black, fade from black, closing shot
const unit = (x) => Math.max(0, Math.min(1, x)), N = (s) => Math.round(s * FPS);

export function frames(api) { return ORDER.reduce((n, id, k) => n + N(k ? CARD : OPEN) + N(api.chapters[id].end), 0) + N(TAIL); }

export function at(api, i) {
  for (let k = 0; k < ORDER.length; k++) {
    const id = ORDER[k], end = api.chapters[id].end, len = k ? CARD : OPEN;
    if (i < N(len)) {
      const s = i / FPS, prev = k ? ORDER[k - 1] : null;
      return {
        ch: prev || id, t: prev ? api.chapters[prev].end : 0, fade: prev ? unit(s / OUT) : 1, playing: false, tail: false,
        card: k ? api.chapters[id].card : TITLE, cardUp: Math.min(unit((s - 0.3) / 0.5), unit((len - s) / 0.5)),
      };
    }
    i -= N(len);
    if (i < N(end)) return { ch: id, t: i / FPS, fade: 1 - unit(i / FPS / IN), playing: true, tail: false, card: null, cardUp: 0 };
    i -= N(end);
  }
  return { ch: 'ship', t: api.chapters.ship.end, fade: 0, playing: false, tail: true, card: null, cardUp: 0 };
}
