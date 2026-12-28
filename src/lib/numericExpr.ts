/** Safe arithmetic expression parser for numeric fields (+, -, *, /, parentheses)
 *  with relative shorthand against the field's current value (e.g. "+30", "*2", "/2",
 *  and "-10" when the field cannot hold negative numbers). */

type Tok =
  | { k: "num"; v: number }
  | { k: "op"; v: "+" | "-" | "*" | "/" }
  | { k: "lp" }
  | { k: "rp" };

function tokenize(src: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
    if (c === "(") { out.push({ k: "lp" }); i++; continue; }
    if (c === ")") { out.push({ k: "rp" }); i++; continue; }
    if (c === "+" || c === "-" || c === "*" || c === "/") { out.push({ k: "op", v: c }); i++; continue; }
    if (c === "×") { out.push({ k: "op", v: "*" }); i++; continue; }
    if (c === "÷") { out.push({ k: "op", v: "/" }); i++; continue; }
    if (c === "−" || c === "–") { out.push({ k: "op", v: "-" }); i++; continue; }
    if ((c >= "0" && c <= "9") || c === ".") {
      const start = i;
      let digits = 0;
      while (i < n && src[i] >= "0" && src[i] <= "9") { i++; digits++; }
      if (i < n && src[i] === ".") {
        i++;
        while (i < n && src[i] >= "0" && src[i] <= "9") { i++; digits++; }
      }
      if (digits === 0) return null;
      if (i < n && (src[i] === "e" || src[i] === "E")) {
        const expStart = i;
        i++;
        if (i < n && (src[i] === "+" || src[i] === "-")) i++;
        let expDigits = 0;
        while (i < n && src[i] >= "0" && src[i] <= "9") { i++; expDigits++; }
        if (expDigits === 0) i = expStart;
      }
      const v = Number(src.slice(start, i));
      if (!Number.isFinite(v)) return null;
      out.push({ k: "num", v });
      continue;
    }
    return null;
  }
  return out;
}

export function evalNumericExpr(
  raw: string,
  currentValue: number,
  opts?: { allowNegative?: boolean },
): number | null {
  // a unit typed after the number is fine ("10 mm", "50%"), and so is a decimal comma ("1,5")
  let s = raw.trim().replace(/([\d).])\s*(?:%|°|"|″|[a-zµ]+(?:\/[a-z]+)?)$/i, "$1");
  if (!s.includes(".")) s = s.replace(/(\d),(\d)/g, "$1.$2");
  if (!s) return null;
  const tokens = tokenize(s);
  if (!tokens || tokens.length === 0) return null;

  const allowNeg = opts?.allowNegative ?? true;
  const first = tokens[0];
  const isRelative =
    Number.isFinite(currentValue) &&
    first.k === "op" &&
    (first.v === "*" || first.v === "/" || first.v === "+" || (first.v === "-" && !allowNeg));

  const stream: Tok[] = isRelative ? [{ k: "num", v: currentValue }, ...tokens] : tokens;
  let pos = 0;

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (pos < stream.length) {
      const tk = stream[pos];
      if (tk.k === "op" && (tk.v === "+" || tk.v === "-")) {
        pos++;
        const right = parseTerm();
        if (right === null) return null;
        left = tk.v === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseUnary();
    if (left === null) return null;
    while (pos < stream.length) {
      const tk = stream[pos];
      if (tk.k === "op" && (tk.v === "*" || tk.v === "/")) {
        pos++;
        const right = parseUnary();
        if (right === null) return null;
        if (tk.v === "/") {
          if (right === 0) return null;
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number | null => {
    if (pos < stream.length) {
      const tk = stream[pos];
      if (tk.k === "op" && (tk.v === "+" || tk.v === "-")) {
        pos++;
        const v = parseUnary();
        if (v === null) return null;
        return tk.v === "-" ? -v : v;
      }
    }
    return parsePrimary();
  };

  const parsePrimary = (): number | null => {
    if (pos >= stream.length) return null;
    const tk = stream[pos];
    if (tk.k === "num") {
      pos++;
      return tk.v;
    }
    if (tk.k === "lp") {
      pos++;
      const v = parseExpr();
      if (v === null) return null;
      if (pos >= stream.length || stream[pos].k !== "rp") return null;
      pos++;
      return v;
    }
    return null;
  };

  const result = parseExpr();
  if (result === null || pos !== stream.length || !Number.isFinite(result)) return null;
  return result;
}
