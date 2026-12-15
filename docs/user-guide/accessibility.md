# Accessibility

Wallaby aims to be a main reading tool for people who use screen readers,
magnifiers, or the keyboard, and for people with dyslexia.

## Reading the way you need

Under **Settings → Reading & library** (saved with your account, so they apply
on every device):
- **Typeface**: serif, sans serif,
  [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/), or
  [OpenDyslexic](https://opendyslexic.org/);
- **text size**, **line height**, **letter spacing** (word spacing grows with
  it), and **reader width**;
- a **background tint**: cream, blue, green, or grey, with matching dark-theme
  versions.

Light, dark, and system themes are at the bottom of the sidebar. When your
system asks to reduce motion, Wallaby jumps instead of scrolling smoothly.

Listening is another way to read: see [Listening](web.md#listening). The
paragraph being read stays in view, and with the natural voice each word is
highlighted.

## Keyboard

Everything works from the keyboard:
- a skip link goes straight to the content, and the focus outline is always
  visible;
- <kbd>?</kbd> lists the [shortcuts](web.md#keyboard-shortcuts). They are
  single keys, so speech input or a stray key press can set one off: turn them
  off with **Use single-key keyboard shortcuts** under **Settings → Reading &
  library**;
- deleting, unsubscribing from a feed, and clearing the listen queue each ask
  you to confirm on the page first;
- the reader's **Notes** and **Assistant** tabs follow the standard tabs
  pattern (arrow keys, <kbd>Home</kbd>, <kbd>End</kbd>).

## Screen readers

Toggle buttons such as **Star**, **Archive**, and **Public sharing** say whether
they are on.

Listening announces when it starts, pauses, resumes, finishes, stops, or
switches voice, and while the natural voice is being prepared. It never
announces each word or paragraph, so it does not talk over your screen reader.

The phone apps label their controls for VoiceOver and TalkBack, and the
listening controls work from the lock screen and headphones.

## Known limits

- Automated checks find only part of what matters; Wallaby has not yet had a
  full manual audit with a screen reader.
- Articles keep the publisher's markup after cleaning: missing image
  descriptions, empty headings, or poor tables in the original stay as they
  are.
- Highlights are made by selecting text with a pointer or the browser's caret
  browsing; there is no dedicated keyboard command yet.
- The natural voice's word highlight is visual only; screen readers hear the
  audio itself.
- Studio's illustrations have no generated descriptions.

How accessibility is tested is described in
[Testing](../development/testing.md#accessibility).
