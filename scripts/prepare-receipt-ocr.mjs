import { copyFile, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const output = new URL("public/receipt-ocr/v7/", root);

await mkdir(output, { recursive: true });

const assets = {
  "worker.min.js": "tesseract.js/dist/worker.min.js",
  ...Object.fromEntries(["lstm", "simd-lstm", "relaxedsimd-lstm"].map((variant) => {
    const file = `tesseract-core-${variant}.wasm.js`;
    return [file, `tesseract.js-core/${file}`];
  })),
  ...Object.fromEntries(["eng", "tha", "hin"].map((language) => {
    const file = `${language}.traineddata.gz`;
    return [file, `@tesseract.js-data/${language}/4.0.0_best_int/${file}`];
  })),
};

await Promise.all(Object.entries(assets).map(([file, source]) =>
  copyFile(new URL(`node_modules/${source}`, root), new URL(file, output)),
));
