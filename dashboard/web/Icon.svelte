<script lang="ts">
  const SHAPES = {
    check: "M3.5 8.5l3 3 6-7",
    warning: "M8 2.5l6 11H2zM8 7v3M8 12v.01",
    open: "M4.5 6.5L8 10l3.5-3.5",
    next: "M6.5 4.5L10 8l-3.5 3.5",
    back: "M9.5 4L5.5 8l4 4",
    close: "M4.5 4.5l7 7M11.5 4.5l-7 7",
    off: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM5.5 8h5",
    upload: "M8 10.5V3M5 5.75L8 2.75l3 3M2.75 10.5v1.75a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V10.5",
    folder: "M2 12V4.25a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z",
    people:
      "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 13.25c.3-2.3 2-3.75 4.5-3.75s4.2 1.45 4.5 3.75M10.5 2.75a2.5 2.5 0 0 1 0 4.5M12 9.75c1.45.5 2.3 1.7 2.5 3.5",
    user: "M8 7.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5zM2.75 13.75c.4-2.5 2.3-4 5.25-4s4.85 1.5 5.25 4",
    organization:
      "M3.5 13.75V3.25a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v10.5M2 13.75h12M6.25 5.25v.01M9.75 5.25v.01M6.25 8v.01M9.75 8v.01M6.75 13.5v-2.5h2.5v2.5",
    settings:
      "M2.5 5h5M11.5 5h2M2.5 11h2M8.5 11h5M9.5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6.5 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    picture:
      "M3 2.75h10a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1zM5.5 7.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5zM2.5 12.25l3.5-3.5 2 2 2.75-2.75 3 3",
    remove: "M3 4.25h10M6.25 4V2.75h3.5V4M4.25 4.5l.5 8.75h6.5l.5-8.75",
    share: "M8 9.5V2.25M5.5 4.5L8 2l2.5 2.5M5 7H3.75v6.25h8.5V7H11",
    show: "M1.5 8S4 3.75 8 3.75 14.5 8 14.5 8 12 12.25 8 12.25 1.5 8 1.5 8zM8 9.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5z",
    hide: "M1.5 8S4 3.75 8 3.75 14.5 8 14.5 8 12 12.25 8 12.25 1.5 8 1.5 8zM3 13L13 3",
    overview: "M2 3.25h5v4H2zM9 3.25h5v4H9zM2 9.25h5v4H2zM9 9.25h5v4H9z",
    log: "M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4v.01M2.5 8v.01M2.5 12v.01",
    switch: "M5 6.25l3-3 3 3M5 9.75l3 3 3-3",
    screen: "M2 3h12v8H2zM5.5 13.5h5",
    light:
      "M8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 1.75v1M8 13.25v1M1.75 8h1M13.25 8h1M3.6 3.6l.7.7M11.7 11.7l.7.7M12.4 3.6l-.7.7M4.3 11.7l-.7.7",
    dark: "M13.25 9.5A5.75 5.75 0 0 1 6.5 2.75a5.75 5.75 0 1 0 6.75 6.75z",
    key: "M5.25 13a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5zM7.25 8.25L13 2.5M10.75 4.75L12.5 6.5",
    save: "M8 2.5V10M5 7.25l3 3 3-3M2.75 10.5v1.75a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V10.5",
  };

  type Props = { name: keyof typeof SHAPES };

  const { name }: Props = $props();
</script>

<svg viewBox="0 0 16 16" aria-hidden="true"><path d={SHAPES[name]} /></svg>

<style>
  svg {
    display: block;
    flex: none;
    inline-size: var(--icon);
    block-size: 1lh;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
