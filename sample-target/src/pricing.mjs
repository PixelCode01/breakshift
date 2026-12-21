/**
 * Checkout pricing and coupon validation.
 */
export function applyCoupon(subtotalCents, coupon) {
  if (!coupon || !coupon.active || subtotalCents <= 0) {
    return subtotalCents;
  }
  const rawDiscount =
    coupon.type === 'percent'
      ? Math.round((subtotalCents * coupon.value) / 100)
      : coupon.value;
  const capped =
    typeof coupon.maxDiscountCents === 'number' && rawDiscount > coupon.maxDiscountCents
      ? coupon.maxDiscountCents
      : rawDiscount;
  const finalPrice = subtotalCents - capped;
  return finalPrice >= 0 ? finalPrice : 0;
}

export function qualifiesForFreeShipping(totalCents, isMember) {
  if (isMember === true) {
    return totalCents > 0;
  }
  return totalCents >= 5000;
}
