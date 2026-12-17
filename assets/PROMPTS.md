# How the images are made

Everything here can be made again.

| File | Made by |
| --- | --- |
| `wordmark.svg`, `favicon.svg`, `fig-01-problem.svg`, `fig-02-loop.svg`, `fig-03-receipt.svg`, `social-card.png` | `npm run assets` (`assets/src/build.mjs`). Numbers come from `bench/results.json` |
| `demo.gif`, `demo.mp4`, `demo.webm` | `npm run demo:record`, then `npm run demo:render`. The session is `assets/demo/demo.tape` |
| photographs | an image model, with the prompts below, then `node assets/src/dither.mjs in.png out.png` |

## The look

A 1984 desktop: white page, pure black, 1-bit dithered photography, windows with a 1px border and a hard 2px shadow. The only colour is a four-band stripe, `#2F3E9E` `#5B2D3F` `#E2382B` `#F2702A`, used sparingly. Type is Geist 600 with tight tracking, and IBM Plex Mono for labels and numbers.

The recurring character is a clerk in a chrome helmet who learned the job by rote. Every person shown is fictional. No logos, no readable text.

## Photographs

The current images were made with Z-Image Turbo (bf16, Apache-2.0) in ComfyUI: 8 steps, `res_multistep`, cfg 1, shift 3. Then each was dithered with `--width 640 --scale 2 --contrast 1.1 --white 200`, which keeps the background and the desks white. Keep the PNG; never save a dithered image as JPEG. Show each one at exactly half its pixel width (the README does), so every dot lands on whole pixels.

| File | Size | Seed | Then |
| --- | --- | --- | --- |
| `hero.png` | 1792×768 | 67 | 40 px trimmed from each side after dithering |
| `fig-01-desk.png` | 1792×768 | 23 | |
| `fig-05-approval.png` | 1536×896 | 41 | cropped to x 40, width 1240, dithered at `--width 520` |

**Hero: the clerk.**

> High-contrast black and white studio photograph, 1980s corporate brochure style, on a seamless pure white background with no visible floor line. Centre foreground: an office clerk in a black suit, white shirt and narrow black tie sits behind a plain white desk. He wears a smooth, rounded, mirror-polished chrome full-face helmet like a motorcycle helmet, with a dark glossy visor covering the whole face: no brim, no peak, no visible face. His black-gloved right arm is raised, holding a wooden-handled rubber stamp in mid-air at shoulder height, high above a single sheet of paper, about to come down. A neat stack of identical papers on each side of the desk. Behind him, two short receding rows of identical clerks in the same chrome helmets, six of them, at identical white desks, every one with the right arm raised and the stamp in mid-air at exactly the same height, perfectly symmetrical. Hard frontal light, deep solid blacks in the suits, crisp silhouettes, bright empty white space at the left and right edges. Deadpan, precise, slightly absurd. No text, no letters, no logos, no watermark, no colour.

**fig. 01: the person doing it by hand.**

> High-contrast black and white studio photograph, 1980s corporate brochure style, on a seamless pure white background with no visible floor line. A tired fictional middle-aged office worker in a white shirt with rolled-up sleeves and a loosened black tie sits side-on at a plain white desk, typing on a boxy 1980s computer terminal. Endless continuous-feed printer paper pours out of the machine, loops over the desk, over the worker's shoulders and piles into a waist-high heap around the chair. The worker looks at the screen with flat resignation. Deep solid blacks in hair, tie, trousers and the terminal's screen, crisp silhouette, generous empty white space on both sides. Deadpan, slightly absurd. The paper is blank. No text, no letters, no logos, no watermark, no colour.

**fig. 05: the approval.**

> High-contrast black and white studio photograph, 1980s corporate brochure style, on a seamless pure white background. Medium shot, the two figures fill the frame from the waist up. On the left a clerk in a black suit stands perfectly still behind a plain white counter, black-gloved hands flat on it, waiting. He wears a smooth, rounded, mirror-polished chrome full-face helmet like a motorcycle helmet, with a dark glossy visor covering the whole face: no brim, no visible face. On the right, across the counter, a fictional woman in a dark blazer leans over a single sheet of paper and signs it with a fountain pen. Hard frontal light, deep solid blacks, crisp silhouettes. Calm, deadpan. No text, no letters, no logos, no watermark, no colour.
