// 서버와 클라이언트가 함께 쓰는 지형 함수 (서버 히트스캔의 지형 가림 판정에도 사용)
(function (root) {
  const SIZE = 250;
  function H(x, z) {
    const m = (cx, cz, a, s) => a * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * s * s));
    return 5 * Math.sin(x * .02) * Math.sin(z * .017) + 3 * Math.sin(x * .05 + 1) * Math.cos(z * .04)
      + m(120, -100, 60, 55) + m(-130, 120, 48, 50) + m(0, 0, 10, 70) + m(-60, -150, 22, 35);
  }
  function rng(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const api = { H, rng, SIZE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Terrain = api;
})(this);
