import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

export interface Card {
  /** The right answer. */
  name: string;
  /** The picture's file name in the pictures folder. */
  file: string;
  /** Heights where the card's text repeats the name, in percent from the top. */
  nameAlsoAt: number[];
}

interface ListedCard extends Card {
  link: string;
}

export async function readCardList(list: URL): Promise<ListedCard[]> {
  const cards = JSON.parse(await readFile(list, "utf8")) as Record<string, unknown>[];
  return cards.map(({ name, image, nameAlsoAt = [] }, index) => {
    if (typeof name !== "string" || !name.trim()) {
      throw new Error(`Card ${index + 1} in the card list has no "name".`);
    }
    if (typeof image !== "string" || !URL.canParse(image)) {
      throw new Error(`Card ${index + 1} in the card list (${name}) needs a link as its "image".`);
    }
    if (!Array.isArray(nameAlsoAt) || !nameAlsoAt.every(Number.isFinite)) {
      throw new Error(`Card ${index + 1} in the card list (${name}) needs numbers in "nameAlsoAt".`);
    }
    const id = createHash("sha256").update(image).digest("hex").slice(0, 16);
    const extension = /\.\w+$/.exec(new URL(image).pathname)?.[0] ?? "";
    return { name, nameAlsoAt, link: image, file: id + extension };
  });
}

/** Reads the card list and downloads any pictures this computer doesn't have yet. */
export async function loadCards(list: URL, pictures: URL): Promise<Card[]> {
  const cards = await readCardList(list);
  const hasPicture = (card: Card) => existsSync(new URL(card.file, pictures));

  await mkdir(pictures, { recursive: true });
  const missing = cards.filter((card) => !hasPicture(card));
  if (missing.length > 0) console.log(`Downloading ${missing.length} card pictures...`);
  // Ten at a time, to go easy on the free website they come from.
  for (let i = 0; i < missing.length; i += 10) {
    await Promise.all(missing.slice(i, i + 10).map((card) => download(card, pictures)));
  }
  return cards.filter(hasPicture);
}

async function download(card: ListedCard, pictures: URL) {
  try {
    const response = await fetch(card.link, { signal: AbortSignal.timeout(20_000) });
    const type = response.headers.get("content-type");
    if (!response.ok) throw new Error(`the website answered ${response.status}`);
    if (!type?.startsWith("image/")) throw new Error(`the link isn't a picture (${type})`);
    await writeFile(new URL(card.file, pictures), await response.bytes());
  } catch (error) {
    console.error(`Leaving out ${card.name}, its picture didn't download: ${error}`);
  }
}
