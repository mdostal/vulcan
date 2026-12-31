// Step 1: candidates. Runs plugin-hive's own generateLogoConcepts / editLogoConcept with another image model behind it.
// K=<key> node generate.mjs --run=<folder> --with=gemini|gateway|xai [--variants=4] [--edit=<id> --ask="..."]
import fs from 'node:fs';
import path from 'node:path';
import { args, hive, postJson, readJson, runDir } from './shared.mjs';

const run = runDir();
const key = process.env.K;
const who = args.with;
if (!key) throw new Error('K is empty: get the key through Portunus');

const gemini = async (prompt, images = []) => {
  const parts = images.map((f) => ({
    inlineData: { mimeType: 'image/png', data: fs.readFileSync(f).toString('base64') }
  }));
  const j = await postJson(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent',
    { 'x-goog-api-key': key },
    {
      contents: [{ parts: [...parts, { text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
    }
  );
  const image = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!image) throw new Error('the answer had no image');
  return { b64_json: image.inlineData.data };
};
const openai = (url, model, more) => async (prompt) =>
  (await postJson(url, { authorization: `Bearer ${key}` }, { model, prompt, n: 1, ...more }))
    .data[0];
const MODELS = {
  gemini,
  gateway: openai(
    'https://ai-gateway.vercel.sh/v1/images/generations',
    'openai/gpt-image-2.6-sunburst',
    {
      size: '1024x1024'
    }
  ),
  xai: openai('https://api.x.ai/v1/images/generations', 'grok-imagine-image-2.0', {
    response_format: 'b64_json'
  })
};
if (!MODELS[who]) throw new Error('--with=gemini, gateway or xai');

const many = (n, one) => Promise.all(Array.from({ length: n }, one)).then((data) => ({ data }));
const client = {
  images: {
    generate: (r) => many(r.n, () => MODELS[who](r.prompt)),
    edit: (r) => many(r.n, () => gemini(r.prompt, [].concat(r.image)))
  }
};
const deps = { env: { OPENAI_API_KEY: 'unused' }, client, fileConverter: async (p) => p };
const { generateLogoConcepts, editLogoConcept } = await hive();
const { brief, directions } = readJson(path.join(run, 'brief.json'));

const keep = (result, out) => {
  result.images.forEach((image, i) => fs.renameSync(image.value, path.join(out, `${i}.png`)));
  fs.writeFileSync(path.join(out, 'prompt.txt'), result.prompt);
};
const only =
  ' This image shows exactly one logo mark, alone, large and centred, flat colours, no text.';
const folder = (name) => {
  const out = path.join(run, 'raw', name);
  fs.mkdirSync(out, { recursive: true });
  return out;
};

const jobs = args.edit
  ? [
      (async () => {
        const out = folder(`edit-${args.edit}`);
        const source = path.join(run, 'marks', `${args.edit}.png`);
        const variants = Math.min(3, Number(args.variants ?? 3));
        keep(
          await editLogoConcept(
            {
              source_images: [source],
              edit_instruction: args.ask + only,
              output_dir: out,
              variants
            },
            deps
          ),
          out
        );
        return `edit of ${args.edit}`;
      })()
    ]
  : directions.map(async (d, i) => {
      const out = folder(`${i + 1}-${who}`);
      keep(
        await generateLogoConcepts(
          {
            brand_brief: brief,
            concept_direction: `${d.name}. ${d.direction}${only}`,
            output_dir: out,
            variants: Number(args.variants ?? 4)
          },
          deps
        ),
        out
      );
      return `direction ${i + 1}`;
    });
const results = await Promise.allSettled(jobs);
for (const r of results)
  console.log(r.status === 'fulfilled' ? `ok ${r.value}` : `error ${r.reason.message}`);
if (results.some((r) => r.status === 'rejected')) process.exitCode = 1;
console.log('complete');
