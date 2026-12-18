/** Safe arithmetic: a tiny recursive-descent parser, never eval. */
export function calculate(expr: string): number {
  const s = expr.replace(/\s+/g, "");
  if (!/^[0-9+\-*/%().]+$/.test(s)) throw new Error("Only numbers and + - * / % ( ) are allowed");
  let i = 0;
  const peek = () => s[i];
  const num = (): number => {
    if (peek() === "(") {
      i++;
      const v = add();
      if (s[i++] !== ")") throw new Error("Missing )");
      return v;
    }
    if (peek() === "-") { i++; return -num(); }
    const m = s.slice(i).match(/^\d+(\.\d+)?/);
    if (!m) throw new Error("Expected a number");
    i += m[0].length;
    return Number(m[0]);
  };
  const mul = (): number => {
    let v = num();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++];
      const r = num();
      if ((op === "/" || op === "%") && r === 0) throw new Error("Division by zero");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  };
  const add = (): number => {
    let v = mul();
    while (peek() === "+" || peek() === "-") v = s[i++] === "+" ? v + mul() : v - mul();
    return v;
  };
  const v = add();
  if (i !== s.length) throw new Error("Unexpected input");
  return Math.round(v * 1e6) / 1e6;
}
