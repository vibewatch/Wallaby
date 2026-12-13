"use client";

import { Check, Download, X } from "lucide-react";
import { useState } from "react";

import { CitedText, type SourceRef } from "@/components/studio/cited-text";

export type ArtifactData = {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  content: unknown;
  mediaUrl: string | null;
  mediaType: string | null;
  durationMs: number | null;
  error: string | null;
  credits: number;
  createdAt: string;
};

type Sourced = { sources?: SourceRef[] };
type Summary = { tldr: string; keyPoints: string[]; questions: string[] };
type Briefing = Sourced & { overview: string; sections: { heading: string; body: string }[]; keyQuotes: { quote: string; source: number }[] };
type StudyGuide = Sourced & { keyConcepts: { term: string; explanation: string; source: number }[]; quiz: { question: string; options: string[]; answer: number; explanation: string }[]; discussionQuestions: string[] };
type Faq = Sourced & { items: { question: string; answer: string }[] };
type Timeline = Sourced & { events: { date: string; event: string; source: number }[] };
type MindMap = { branches: { label: string; children: { label: string; children: { label: string }[] }[] }[] };
type Podcast = { segments: { speaker: "host" | "guest"; text: string }[] };
type Illustration = { alt: string; prompt: string; width: number; height: number };

export function formatDuration(ms: number | null): string {
  if (!ms) return "";
  const seconds = Math.round(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function SourceTag({ n, sources }: { n: number; sources?: SourceRef[] }) {
  const source = sources?.find((item) => item.n === n);
  return source ? <CitedText text={`[${n}]`} sources={sources} /> : null;
}

function Quiz({ quiz }: { quiz: StudyGuide["quiz"] }) {
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const score = Object.entries(answers).filter(([index, choice]) => quiz[Number(index)]?.answer === choice).length;
  return (
    <div className="quiz">
      {quiz.map((item, index) => {
        const chosen = answers[index];
        return (
          <fieldset key={index} className="quiz-question">
            <legend>{index + 1}. {item.question}</legend>
            {item.options.map((option, choice) => {
              const state = chosen === undefined ? "" : choice === item.answer ? "correct" : choice === chosen ? "wrong" : "";
              return (
                <button type="button" key={choice} className={`quiz-option ${state}`} disabled={chosen !== undefined} onClick={() => setAnswers((current) => ({ ...current, [index]: choice }))}>
                  {state === "correct" ? <Check size={14} /> : state === "wrong" ? <X size={14} /> : <span className="quiz-bullet">{String.fromCharCode(65 + choice)}</span>}
                  {option}
                </button>
              );
            })}
            {chosen !== undefined ? <p className="quiz-explanation">{item.explanation}</p> : null}
          </fieldset>
        );
      })}
      {Object.keys(answers).length === quiz.length ? <p className="quiz-score" role="status">You got {score} of {quiz.length}.</p> : null}
    </div>
  );
}

/** A generated document, laid out for its kind. */
export function ArtifactView({ artifact }: { artifact: ArtifactData }) {
  const content = artifact.content as Record<string, unknown> | null;
  if (artifact.status === "failed") return <p className="studio-error">{artifact.error ?? "This could not be generated."}</p>;
  if (artifact.status !== "ready" || !content) return null;

  switch (artifact.kind) {
    case "summary": {
      const summary = content as unknown as Summary;
      return (
        <div className="artifact-summary">
          <p className="summary-tldr">{summary.tldr}</p>
          <ul className="summary-points">{summary.keyPoints.map((point) => <li key={point}>{point}</li>)}</ul>
        </div>
      );
    }
    case "briefing": {
      const doc = content as unknown as Briefing;
      return (
        <div className="artifact-doc">
          <CitedText text={doc.overview} sources={doc.sources} />
          {doc.sections.map((section) => <section key={section.heading}><h4>{section.heading}</h4><CitedText text={section.body} sources={doc.sources} /></section>)}
          {doc.keyQuotes.length ? <div className="artifact-quotes">{doc.keyQuotes.map((quote) => <blockquote key={quote.quote}>“{quote.quote}” <SourceTag n={quote.source} sources={doc.sources} /></blockquote>)}</div> : null}
        </div>
      );
    }
    case "study_guide": {
      const guide = content as unknown as StudyGuide;
      return (
        <div className="artifact-doc">
          <h4>Key concepts</h4>
          <dl className="concepts">{guide.keyConcepts.map((concept) => <div key={concept.term}><dt>{concept.term} <SourceTag n={concept.source} sources={guide.sources} /></dt><dd>{concept.explanation}</dd></div>)}</dl>
          <h4>Check your understanding</h4>
          <Quiz quiz={guide.quiz} />
          <h4>To discuss</h4>
          <ul>{guide.discussionQuestions.map((question) => <li key={question}>{question}</li>)}</ul>
        </div>
      );
    }
    case "faq": {
      const faq = content as unknown as Faq;
      return <div className="artifact-doc faq">{faq.items.map((item) => <details key={item.question}><summary>{item.question}</summary><CitedText text={item.answer} sources={faq.sources} /></details>)}</div>;
    }
    case "timeline": {
      const timeline = content as unknown as Timeline;
      return <ol className="timeline">{timeline.events.map((event, index) => <li key={index}><time>{event.date}</time><p>{event.event} <SourceTag n={event.source} sources={timeline.sources} /></p></li>)}</ol>;
    }
    case "mind_map": {
      const map = content as unknown as MindMap;
      return (
        <div className="mind-map">
          <div className="mind-root">{artifact.title}</div>
          <ul>
            {map.branches.map((branch) => (
              <li key={branch.label}>
                <span className="mind-node level-1">{branch.label}</span>
                <ul>
                  {branch.children.map((child) => (
                    <li key={child.label}>
                      <span className="mind-node level-2">{child.label}</span>
                      <ul>{child.children.map((leaf) => <li key={leaf.label}><span className="mind-node level-3">{leaf.label}</span></li>)}</ul>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      );
    }
    case "audio_overview":
    case "narration": {
      const podcast = content as unknown as Podcast;
      return (
        <div className="artifact-audio">
          {artifact.mediaUrl ? <audio controls preload="metadata" src={artifact.mediaUrl} /> : null}
          {podcast.segments?.length ? (
            <details className="transcript"><summary>Transcript</summary>
              {podcast.segments.map((segment, index) => <p key={index}><strong>{segment.speaker === "host" ? "Host" : "Guest"}</strong> {segment.text}</p>)}
            </details>
          ) : null}
        </div>
      );
    }
    case "illustration": {
      const picture = content as unknown as Illustration;
      return artifact.mediaUrl ? (
        <figure className="artifact-illustration">
          {/* Generated media is private and served from the API, so the image optimizer is not used. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={artifact.mediaUrl} alt={picture.alt} width={picture.width} height={picture.height} />
          <figcaption>{picture.alt} <a href={artifact.mediaUrl} download><Download size={13} /> Download</a></figcaption>
        </figure>
      ) : null;
    }
    default:
      return null;
  }
}
