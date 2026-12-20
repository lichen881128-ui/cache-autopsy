// Tenths of a microcent/token = millidollars per million tokens.
// input, cache read, 5m write, output. Standard context, no batch or tier discounts.
export const prices={
  opus:[5000,500,6250,25000], legacyOpus:[15000,1500,18750,75000],
  sonnet:[3000,300,3750,15000], haiku:[1000,100,1250,5000],
  gpt5:[1250,125,1250,10000], gpt52:[1750,175,1750,14000],
  gpt54:[2500,250,2500,15000], pro:[15000,15000,15000,120000]
}
export const cents=n=>(n+5000000n)/10000000n
export function money(n){
  const c=cents(n<0n?-n:n)
  return `${n<0n?'-':''}$${c/100n}.${String(c%100n).padStart(2,'0')}`
}
