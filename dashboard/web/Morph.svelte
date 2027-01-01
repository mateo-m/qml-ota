<script lang="ts">
  import { classic, type TorphPlugin } from "torph";
  import { TextMorph } from "torph/svelte";

  type Props = { text: string };

  const { text }: Props = $props();

  const MOVE_MS = 360;

  // The spring of `spring.ts` with a duration of `MOVE_MS`, as a weight on a real one.
  const ease = { stiffness: 685, damping: 52.35, mass: 1 };

  // A new word waits until the words next to it made room, and an old one goes before they take its place. Without this
  // they are on top of each other for some frames. The digits of a number roll, but a version is a word.
  const inTurn: TorphPlugin = {
    ...classic(),
    name: "in-turn",
    runs: {
      claim: (run) => !/^[\d,]+$/.test(run.map(({ string }) => string).join("")),
      enter: (boxes, { animate }) =>
        boxes.map((box) =>
          animate(box, [{ opacity: 0 }, { opacity: 1 }], {
            duration: MOVE_MS * 0.4,
            delay: MOVE_MS * 0.4,
            fill: "backwards",
          }),
        ),
      exit: (boxes, { animate }) =>
        boxes.map((box) => animate(box, { opacity: 0 }, { duration: MOVE_MS * 0.2, fill: "forwards" })),
    },
  };

  let changedAt = -Infinity;

  // A pointer that goes over the bars changes a number before the last change is at its place, and then the digits pile
  // up. The text changes at once until the pointer is slower.
  const isFast = $derived.by(() => {
    void text;

    const before = changedAt;

    changedAt = performance.now();

    return changedAt - before < MOVE_MS;
  });
</script>

<TextMorph as="span" {text} {ease} disabled={isFast} plugins={[inTurn]} />
