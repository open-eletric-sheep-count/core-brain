// test/stopwords.selftest.mts — a function word is not a subject, in any of the languages the stop list covers.
//
// Measured 2026-12-26: with English-only stop words, «Vamos começar com o primeiro subitem» pulled every
// Portuguese memory through «com», so the same memories came back for almost every message.

import { searchHybrid } from "../engine/search.ts";

let pass = 0;
let fail = 0;
const line = (ok: boolean, text: string) => {
  const n = pass + fail + 1;
  if (ok) { pass += 1; console.log(`PASS ${n} ${text}`); }
  else { fail += 1; console.log(`FAIL ${n} ${text}`); }
};

const records = [
  { id: "orders", text: "Página de encomendas: abre com sessão iniciada e mostra o total para cada pedido." },
  { id: "subitem", text: "Um subitem da lista só fecha depois do pai." },
  { id: "pedidos", text: "Los pedidos de la tienda se revisan con el historial." },
];
const found = async (query: string) => (await searchHybrid(records, query, 5)).hits.map((hit) => hit.record.id);

const portuguese = await found("Vamos começar com o primeiro subitem para você");
line(!portuguese.includes("orders"), `«com», «para» and «você» bring no memory (got ${JSON.stringify(portuguese)})`);
line(portuguese.includes("subitem"), "the subject word still finds its memory");
const spanish = await found("lo que hay con el tiempo de la semana");
line(!spanish.includes("pedidos"), `Spanish function words bring no memory (got ${JSON.stringify(spanish)})`);
const english = await found("this and that with the weather");
line(english.length === 0, `English function words still bring none (got ${JSON.stringify(english)})`);

console.log(`stopwords: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
