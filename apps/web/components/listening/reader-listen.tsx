"use client";

import { Headphones, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import { useListening } from "@/components/listening/listening-provider";
import { blockText, readableBlocks } from "@/lib/ai/blocks";

function articleBlocks(): Element[] {
  const root = document.querySelector(".reader-article .article-content");
  return root ? readableBlocks(root) : [];
}

type ReaderEntry = { id: string; title: string; domain: string | null; image: string | null; language: string | null; listenParagraph: number | null };

/**
 * The reader's Listen button. When the article was listened to part of the way, on this device or
 * another, it offers to continue from that paragraph or to start over. The article's paragraphs
 * are attached to the player so the one being read is highlighted.
 */
export function ReaderListen({ entry }: { entry: ReaderEntry }) {
  const { track, current, play, close, attachReader } = useListening();
  const [count, setCount] = useState(0);
  const [resume, setResume] = useState(entry.listenParagraph);
  const active = track?.kind === "entry" && track.id === entry.id;

  useEffect(() => {
    let detach = () => {};
    // After a frame, so the annotator has rendered the article.
    // The article is walked once for both the player and the count.
    const findBlocks = () => {
      const blocks = articleBlocks();
      setCount(blocks.length);
      return blocks;
    };
    const frame = requestAnimationFrame(() => { detach = attachReader(entry.id, findBlocks); });
    return () => { cancelAnimationFrame(frame); detach(); };
  }, [attachReader, entry.id]);

  // Stopping part of the way offers to continue from there.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (active) setResume(current); }, [active, current]);

  function start(from: number) {
    play({ kind: "entry", id: entry.id, title: entry.title, domain: entry.domain, image: entry.image, language: entry.language, paragraphs: articleBlocks().map(blockText) }, from);
  }

  if (active) {
    return <button type="button" className="listen-button active" onClick={close}><Headphones size={15} /> Listening</button>;
  }
  if (resume !== null && resume > 0 && resume < count) {
    return (
      <span className="listen-resume">
        <button type="button" className="listen-button" onClick={() => start(resume)}><Headphones size={15} /> Continue from paragraph {resume + 1}</button>
        <button type="button" className="listen-button quiet" onClick={() => start(0)}><RotateCcw size={13} /> Start from the beginning</button>
      </span>
    );
  }
  return <button type="button" className="listen-button" onClick={() => start(0)}><Headphones size={15} /> Listen</button>;
}
