import { mutationOptions } from "@tanstack/svelte-query";

import { PICTURE_SIZE } from "../shared/limits.ts";
import { api, Failure, readAnswer } from "./api.ts";

/** Whose picture it is: the person who is signed in, or an organization. */
export type PictureOwner = { readonly kind: "person" } | { readonly kind: "organization"; readonly slug: string };

export type Picture = { readonly file: File; readonly address: string };

const NO_PICTURE = "Your browser cannot open this file. Choose a PNG, JPEG, WebP or SVG picture.";

const fail = () => {
  throw new Failure(NO_PICTURE);
};

export const getPictureAddress = (id: string) => `/api/pictures/${id}`;

const loadImage = async (address: string) => {
  const image = new Image();

  image.src = address;
  await image.decode();

  return image;
};

// The content security policy lets a page show data URLs, but no blob URLs.
const readAddress = (file: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();

    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(file);
  });

/** A small square from any picture, without what a camera writes into its files. A face fills the square, and a logo
    stays whole. */
export const readPicture = async (file: File, { kind }: PictureOwner): Promise<Picture> => {
  const image = await readAddress(file).then(loadImage).catch(fail);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  // An SVG can be without a size.
  const width = image.naturalWidth || PICTURE_SIZE;
  const height = image.naturalHeight || PICTURE_SIZE;
  const fit = kind === "person" ? Math.max : Math.min;
  const scale = fit(PICTURE_SIZE / width, PICTURE_SIZE / height);

  canvas.width = PICTURE_SIZE;
  canvas.height = PICTURE_SIZE;
  if (!context) return fail();

  context.imageSmoothingQuality = "high";
  context.drawImage(
    image,
    (PICTURE_SIZE - width * scale) / 2,
    (PICTURE_SIZE - height * scale) / 2,
    width * scale,
    height * scale,
  );

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/png");
  });

  return blob
    ? { file: new File([blob], "picture.png", { type: blob.type }), address: canvas.toDataURL("image/png") }
    : fail();
};

const getRoute = (owner: PictureOwner) =>
  owner.kind === "person" ? api.account.picture : api.organizations({ slug: owner.slug }).picture;

/** One change after the other, or an older picture could arrive after the last one. */
const scope = { id: "picture" };

export const savePictureMutation = (owner: PictureOwner) =>
  mutationOptions({
    scope,
    mutationFn: (picture: File) => readAnswer(getRoute(owner).put({ picture })),
    onSuccess: async ({ id }, _picture, _result, { client }) => {
      // Otherwise the initials would show for a moment before the new picture.
      await loadImage(getPictureAddress(id)).catch(() => undefined);
      await client.invalidateQueries();
    },
  });

export const removePictureMutation = (owner: PictureOwner) =>
  mutationOptions({
    scope,
    mutationFn: () => readAnswer(getRoute(owner).delete()),
    onSuccess: (_data, _values, _result, { client }) => client.invalidateQueries(),
  });
