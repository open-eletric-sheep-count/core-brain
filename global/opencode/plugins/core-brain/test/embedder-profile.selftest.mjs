// test/embedder-profile.selftest.mjs — choosing the embedding model.
//
// USER decisions: the default is the multilingual model (2026-11-20); the English-only
// `bge-small-en` profile was removed (2026-12-24).
//
// What is pinned:
//   1. with no env, the embedder is the multilingual model, dim 384;
//   2. the removed `bge-small-en` profile is REFUSED with a named error, like any unknown profile;
//   3. an unknown profile is REFUSED with a named error (fail closed, never a silent fallback).

import {
  activeProfileName,
  createConfiguredEmbedder,
  MULTILINGUAL_MODEL_ID,
  DEFAULT_EMBED_PROFILE,
} from "../engine/embedder.ts";

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

delete process.env.CORE_BRAIN_EMBED_MODEL;
const base = createConfiguredEmbedder();
check("no env: the default profile is multilingual", DEFAULT_EMBED_PROFILE === "multilingual-minilm",
  DEFAULT_EMBED_PROFILE);
check("no env: default model", base.id === MULTILINGUAL_MODEL_ID, base.id);
check("no env: dimension 384", base.dim === 384, String(base.dim));
check("no env: the resolver reports the same name", activeProfileName() === DEFAULT_EMBED_PROFILE,
  activeProfileName());

process.env.CORE_BRAIN_EMBED_MODEL = "multilingual-minilm";
const multi = createConfiguredEmbedder();
check("multilingual-minilm: model id", multi.id === MULTILINGUAL_MODEL_ID, multi.id);
check("multilingual-minilm: dimension 384", multi.dim === 384, String(multi.dim));

process.env.CORE_BRAIN_EMBED_MODEL = "bge-small-en";
let removed = null;
try {
  createConfiguredEmbedder();
} catch (error) {
  removed = String((error && error.message) || error);
}
check("the removed bge-small-en profile is refused", String(removed).includes("bge-small-en"), String(removed));

process.env.CORE_BRAIN_EMBED_MODEL = "does-not-exist";
let refused = null;
try {
  createConfiguredEmbedder();
} catch (error) {
  refused = String((error && error.message) || error);
}
check("an unknown profile is refused", refused !== null, "no error was thrown");
check("the error names the profile", String(refused).includes("does-not-exist"), String(refused));

delete process.env.CORE_BRAIN_EMBED_MODEL;
console.log(failures === 0 ? "PROFILE OK" : `PROFILE FAILED (${failures})`);
process.exitCode = failures === 0 ? 0 : 1;
