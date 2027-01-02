export const getText = (values: FormData, name: string) => {
  const value = values.get(name);

  return typeof value === "string" ? value : "";
};
