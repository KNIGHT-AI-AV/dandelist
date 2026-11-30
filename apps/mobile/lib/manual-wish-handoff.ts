export type ManualWishHandoff = { signIn: number; text: string };

let pending: ManualWishHandoff | undefined;

export function handOffManualWish(wish: ManualWishHandoff) {
  pending = wish;
  return { pathname: "/wishes/manual", params: { fromResearch: "1" } } as const;
}

export function takeManualWish(signIn: number) {
  const wish = pending;
  pending = undefined;
  if (!wish || wish.signIn !== signIn) return;

  const text = wish.text.trim();
  const name = text.replace(/\s+/g, " ").slice(0, 200).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return { name, note: name === text ? "" : text };
}
