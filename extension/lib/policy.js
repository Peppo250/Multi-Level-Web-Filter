// Level 2 page policy: decides from the signals the content script collected whether a page on an
// otherwise good website is itself bad (adult). Pure function so tests can exercise it directly.
export function decidePage(sig, threshold) {
  if (sig.declaredAdult) return { block: true, reason: `the page declares itself adult-only (${sig.declaredAdult})` };
  const textShare = sig.textChars ? sig.explicitChars / sig.textChars : 0;
  if (sig.explicitBlocks >= 3 && textShare >= 0.3) {
    return { block: true, reason: `${sig.explicitBlocks} explicit text passages (${Math.round(textShare * 100)}% of the page text)` };
  }
  if (sig.adultMedia >= 4 && sig.adultMedia / Math.max(1, sig.media) >= 0.25) {
    return { block: true, reason: `${sig.adultMedia} embedded items come from adult websites` };
  }
  if (sig.adultAdNetwork) return { block: true, reason: `the page uses an adult-only ad network (${sig.adultAdNetwork})` };
  if (sig.adultTitle && (sig.adultLinkShare || 0) >= 0.2) {
    return { block: true, reason: `adult listing page (adult title and ${Math.round(sig.adultLinkShare * 100)}% of link titles)` };
  }
  if (sig.headScore >= threshold && (sig.explicitBlocks >= 1 || sig.adultMedia >= 1 || (sig.linkScore || 0) >= threshold)) {
    return { block: true, reason: "explicit page title/description backed by explicit content" };
  }
  return { block: false };
}

