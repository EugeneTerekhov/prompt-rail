// Declarative Psychoscript UI for the rail overlay and the wheel dialog.
// State, timers and host actions live in init.js; these builders only turn
// the computed view model into `ui.*` nodes.

const ui = require("@opencode/ui");
const { dateKey } = require("./model");

const RAIL_WIDTH = 46;
const RAIL_PAD_X = 8;
const RAIL_PAD_TOP = 10;
const RAIL_PAD_BOTTOM = 8;
const RAIL_GAP = 8;
const TICK_HIT = 10;
const TICK_GAP = 2;
/** A dash's hit height plus the gap between dashes; keep in sync with the track. */
const TICK_STEP = TICK_HIT + TICK_GAP;
/** Height of the fade over the window edge where the track continues. */
const EDGE_FADE = 14;
const PREVIEW_WIDTH = 340;
// The rail background token is opaque; fading to transparent over it masks the
// dashes at the edge exactly like the previous CSS mask did.
const TRANSPARENT = ui.hex("#00000000");

// Shared typography, frozen so the host decodes each style once.
const COUNT = Object.freeze({
  size: 10,
  lineHeight: 14,
  color: "text-weak",
  tabular: true,
  noWrap: true,
  w: "full",
  textAlign: "center",
});
const ROW_INDEX = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-weak",
  tabular: true,
  noWrap: true,
  minW: 34,
});
const ROW_TITLE = Object.freeze({
  size: 13,
  lineHeight: 18,
  color: "text-base",
  noWrap: true,
  truncate: true,
  grow: 1,
  shrink: true,
  minW: 0,
});
const LIST_DATE = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-weaker",
  noWrap: true,
  px: 8,
  pt: 6,
  pb: 2,
});
const PREVIEW_HEAD = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-weak",
  tabular: true,
  noWrap: true,
});
const PREVIEW_TIME = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-weaker",
  tabular: true,
  noWrap: true,
});
const PREVIEW_TEXT = Object.freeze({
  size: 13,
  lineHeight: 20,
  color: "text-base",
  wrap: true,
  selectable: true,
  w: "full",
});
const EMPTY_TEXT = Object.freeze({
  size: 13,
  lineHeight: 20,
  color: "text-weaker",
  wrap: true,
  textAlign: "center",
});
const HINT = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-weaker",
  wrap: true,
  grow: 1,
  shrink: true,
  minW: 0,
});
const COUNT_RIGHT = Object.freeze({
  size: 12,
  lineHeight: 16,
  color: "text-weaker",
  tabular: true,
  noWrap: true,
});

/** The preview's header: request position and local timestamp. */
function previewHeader(entry, total, I18n, key) {
  return ui.row(
    { key, w: "full", justify: "between", align: "center", gap: 8 },
    [
      ui.text(`${entry.index}/${total}`, PREVIEW_HEAD, { key: "index" }),
      ui.text(I18n.Date(entry.createdAt, "monthDayTime"), PREVIEW_TIME, { key: "time" }),
    ],
  );
}

/** The scrollable preview body: full request text and attachment labels. */
function previewBody(entry, I18n, style) {
  const children = [
    ui.text(entry.text || I18n.T("wheel.noText"), PREVIEW_TEXT, { key: "preview-text" }),
  ];

  if (entry.attachments.length > 0) {
    const chips = entry.attachments.map((name, position) =>
      ui.badge({
        key: `attachment-${position}-${name}`,
        text: name,
        variant: "subtle",
      }),
    );
    children.push(ui.row({ key: "preview-attachments", w: "full", gap: 4, wrap: true }, chips));
  }

  return ui.col(
    { key: "preview-scroll", w: "full", gap: 6, scrollY: true, ...style },
    children,
  );
}

/** The rail: a slim dashed overview pinned to the right edge of the window. */
function rail(data, env) {
  const I18n = env.I18n;
  const children = [];

  children.push(ui.text(`${data.currentIndex + 1}/${data.requests.length}`, COUNT, { key: "rail-count" }));

  const ticks = [];
  const visualStart =
    typeof data.visualStart === "number" && Number.isFinite(data.visualStart)
      ? data.visualStart
      : data.start;
  for (let index = 0; index < data.requests.length; index++) {
    const entry = data.requests[index];
    const current = index === data.currentIndex;
    const hovered =
      entry.messageID === data.highlightedID || entry.messageID === data.hoveredID;
    // The JS animation state owns the slide and the 120ms dash transitions, so
    // both can be interrupted smoothly without relying on host springs.

    const dash = data.dashes && typeof data.dashes.get === "function"
      ? data.dashes.get(entry.messageID)
      : null;
    const dashWidth = dash
      ? dash.w
      : current
        ? 18
        : hovered
          ? 16
          : 10;
    const dashOpacity = dash
      ? dash.o
      : current
        ? 1
        : hovered
          ? 0.8
          : 0.35;
    ticks.push(
      ui.box(
        {
          key: `tick-${entry.messageID}`,
          w: 22,
          h: TICK_HIT,
          role: "button",
          label: I18n.T("rail.tick", {
            index: entry.index,
            total: data.requests.length,
            title: entry.title,
          }),
          cursor: "pointer",
          focusable: true,
          justify: "end",
          align: "center",
          onPress: () => env.jumpTo(entry.messageID),
          onHover: (event) => env.hoverRail(entry.messageID, event.entered === true),
        },
        [
          ui.box({
            key: "dash",
            w: dashWidth,
            h: 2,
            radius: 1,
            fill: current ? "accent" : "text-faint",
            opacity: dashOpacity,
          }),
        ],
      ),
    );
  }

  const ticksHeight = data.size * TICK_STEP - TICK_GAP;
  const moreAbove = data.start > 0;
  const moreBelow = data.start + data.size < data.requests.length;
  const ticksChildren = [
    // All dashes stay in flow on one track; the clipped canvas is the window.
    // The track's layout top is stepped from the plugin's explicit animation,
    // which keeps the slide independent of host offset/layout springs.
    ui.col(
      {
        key: "rail-ticks-track",
        pin: { top: -visualStart * TICK_STEP, left: 0, right: 0 },
        gap: TICK_GAP,
      },
      ticks,
    ),
  ];
  if (moreAbove) {
    ticksChildren.push(
      ui.box({
        key: "rail-ticks-fade-above",
        pin: { top: 0, left: 0, right: 0 },
        h: EDGE_FADE,
        gradient: ["surface-1", TRANSPARENT],
        angle: 180,
      }),
    );
  }
  if (moreBelow) {
    ticksChildren.push(
      ui.box({
        key: "rail-ticks-fade-below",
        pin: { bottom: 0, left: 0, right: 0 },
        h: EDGE_FADE,
        gradient: [TRANSPARENT, "surface-1"],
        angle: 180,
      }),
    );
  }
  children.push(
    // The canvas is the clipped wheel viewport: it takes scroll over the
    // dashes like the previous DOM strip's wheel listener, while its children
    // keep the clickable, hoverable tick boxes.
    ui.canvas(
      {
        key: "rail-ticks",
        w: 22,
        h: ticksHeight,
        clip: true,
        role: "group",
        shapes: [],
        onScroll: (event) => env.scrollRail(event),
      },
      ticksChildren,
    ),
  );

  children.push(
    ui.iconButton({
      key: "rail-open",
      icon: "outline-dots",
      label: I18n.T("rail.open"),
      help: I18n.T("rail.open"),
      helpSide: "left",
      variant: "ghost-muted",
      size: "small",
      onPress: () => env.openWheel(),
    }),
  );

  if (data.preview) {
    const entry = data.preview;
    children.push(
      ui.col(
        {
          key: "rail-preview",
          pin: { right: RAIL_WIDTH + 8, top: 0 },
          w: PREVIEW_WIDTH,
          maxH: 300,
          gap: 6,
          pad: 12,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
          radius: 10,
          shadow: "floating",
          enter: "fade",
          exit: "fade",
        },
        [
          previewHeader(entry, data.requests.length, I18n, "rail-preview-head"),
          previewBody(entry, I18n, { maxH: 220 }),
        ],
      ),
    );
  }

  return ui.col(
    {
      key: "prompt-rail",
      pin: { right: 10, top: data.top },
      w: RAIL_WIDTH,
      px: RAIL_PAD_X,
      pt: RAIL_PAD_TOP,
      pb: RAIL_PAD_BOTTOM,
      gap: RAIL_GAP,
      align: "center",
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: RAIL_WIDTH / 2,
      shadow: "raised",
      opacity:
        typeof data.panelOpacity === "number" && Number.isFinite(data.panelOpacity)
          ? data.panelOpacity
          : 0.7,
      onHover: (event) => env.hoverPanel(event.entered === true),
    },
    children,
  );
}

/** The wheel dialog: search, request list and preview, with jump/quote actions. */
function wheel(data, env) {
  const I18n = env.I18n;
  const children = [];

  children.push(
    ui.dialogHeader({
      key: "wheel-header",
      title: I18n.T("wheel.title"),
      closeLabel: I18n.T("common.close"),
      wrapTitle: false,
    }),
  );

  const mainChildren = [];

  mainChildren.push(
    ui.row({ key: "wheel-toolbar", w: "full", gap: 8, align: "center" }, [
      ui.field({
        key: "wheel-search",
        editor: env.searchEditor,
        grow: 1,
        minW: 0,
        label: I18n.T("wheel.search"),
        placeholder: I18n.T("wheel.placeholder"),
        icon: "magnifying-glass",
        clearable: true,
        keys: [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          "Escape",
          "Mod+Enter",
        ],
        onSubmit: () => env.revealSelected(),
      }),
      ui.text(`${data.filtered.length} / ${data.requests.length}`, COUNT_RIGHT, {
        key: "wheel-count",
      }),
    ]),
  );

  const listChildren = [];
  if (data.filtered.length === 0) {
    listChildren.push(
      ui.col({ key: "wheel-empty", w: "full", pad: 24, center: true }, [
        ui.text(
          data.requests.length === 0 ? I18n.T("wheel.empty") : I18n.T("wheel.noResults"),
          EMPTY_TEXT,
          { key: "wheel-empty-text" },
        ),
      ]),
    );
  } else {
    for (let position = 0; position < data.visible.length; position++) {
      const entry = data.visible[position];
      const absolute = data.start + position;
      const previous = absolute > 0 ? data.filtered[absolute - 1] : null;
      if (!previous || dateKey(previous.createdAt) !== dateKey(entry.createdAt)) {
        listChildren.push(
          ui.text(I18n.Date(entry.createdAt, "monthDayYear"), LIST_DATE, {
            key: `date-${entry.messageID}`,
          }),
        );
      }

      const current = entry.messageID === data.currentID;
      const rowChildren = [
        ui.text(`${entry.index}/${data.requests.length}`, ROW_INDEX, {
          key: "row-index",
          color: current ? "text-interactive" : "text-weak",
        }),
        ui.text(entry.title || I18n.T("wheel.noText"), ROW_TITLE, { key: "row-title" }),
      ];
      if (entry.attachments.length > 0) {
        rowChildren.push(
          ui.badge({
            key: "row-attachments",
            text: String(entry.attachments.length),
            variant: "subtle",
          }),
        );
      }
      if (current) {
        rowChildren.push(ui.box({ key: "row-current-dot", w: 6, h: 6, radius: 3, fill: "accent" }));
      }

      listChildren.push(
        ui.box(
          {
            key: `row-${entry.messageID}`,
            w: "full",
            minH: 30,
            gap: 8,
            px: 8,
            py: 4,
            radius: 7,
            align: "center",
            role: "button",
            label: `${entry.index}/${data.requests.length} ${entry.title || I18n.T("wheel.noText")}`,
            cursor: "pointer",
            focusable: true,
            selected: entry.messageID === data.selectedID,
            hover: "surface-hover",
            press: "surface-press",
            hoverTransition: "instant",
            onPress: () => env.pressRow(entry),
            onHover: (event) => env.hoverRow(entry.messageID, event.entered === true),
          },
          rowChildren,
        ),
      );
    }
  }

  mainChildren.push(
    ui.col(
      {
        key: "wheel-list",
        w: "full",
        grow: 1,
        minH: 180,
        gap: 2,
        pad: 4,
        border: "border-weak",
        borderWidth: 1,
        radius: 10,
        scrollY: true,
      },
      listChildren,
    ),
  );

  const bodyChildren = [
    ui.col(
      { key: "wheel-main", grow: 1, minW: 0, minH: 0, gap: 10 },
      mainChildren,
    ),
  ];

  if (!data.narrow) {
    const previewChildren = [];
    if (data.preview) {
      previewChildren.push(
        previewHeader(data.preview, data.requests.length, I18n, "wheel-preview-head"),
        previewBody(data.preview, I18n, { grow: 1, minH: 0 }),
      );
    } else {
      previewChildren.push(
        ui.text(I18n.T("wheel.previewEmpty"), EMPTY_TEXT, { key: "wheel-preview-empty" }),
      );
    }
    bodyChildren.push(
      ui.frame(
        {
          key: "wheel-preview",
          grow: 1,
          minW: 0,
          minH: 0,
          pl: 16,
          gap: 8,
          border: "border-weak",
          borderSides: [0, 0, 0, 1],
        },
        previewChildren,
      ),
    );
  }

  children.push(
    ui.row(
      { key: "wheel-body", w: "full", grow: 1, minH: 0, gap: 16, px: 16, py: 8, align: "stretch" },
      bodyChildren,
    ),
  );

  children.push(
    ui.row(
      { key: "wheel-footer", w: "full", gap: 8, align: "center", justify: "between", pad: 16 },
      [
        ui.text(I18n.T("wheel.hint"), HINT, { key: "wheel-hint" }),
        ui.row({ key: "wheel-actions", gap: 8, align: "center", shrink: true }, [
          ui.button({
            key: "wheel-quote",
            text: I18n.T("wheel.quote"),
            variant: "ghost",
            disabled: !data.quotable,
            onPress: () => env.quoteSelected(),
          }),
          ui.button({
            key: "wheel-jump",
            text: I18n.T("wheel.jump"),
            variant: "contrast",
            onPress: () => env.revealSelected(),
          }),
        ]),
      ],
    ),
  );

  return ui.frame(
    {
      key: "wheel-frame",
      w: "full",
      h: "full",
      dir: I18n.Direction(),
      gap: 0,
      keys: [
        "ArrowUp",
        "ArrowDown",
        "PageUp",
        "PageDown",
        "Home",
        "End",
        "Enter",
        "mod+Enter",
        "Escape",
      ],
      onKey: (event) => env.onWheelKey(event),
    },
    children,
  );
}

module.exports = { rail, wheel };
