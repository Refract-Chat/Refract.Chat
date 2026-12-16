import { useEffect, useState, type ReactNode } from "react";
import { choosePhraseIndex, PAGE_PHRASES, type PageHeadingPage } from "./pagePhrases";

// Remember the last phrase for each page during this app session. Keeping this
// outside the component lets a return visit pick something new without storage.
const lastPhraseByPage: Partial<Record<PageHeadingPage, number>> = {};

interface PageHeadingProps {
  page: PageHeadingPage;
  children?: ReactNode;
  /** the phrase on one line with its eyebrow, for a page that sits beside a sidebar */
  compact?: boolean;
}

function VisitHeading({ page, children, compact = false }: PageHeadingProps) {
  const [index] = useState(() => choosePhraseIndex(PAGE_PHRASES[page].length, lastPhraseByPage[page]));
  const phrase = PAGE_PHRASES[page][index];

  useEffect(() => {
    lastPhraseByPage[page] = index;
  }, [page, index]);

  return (
    <header className={`shell-page-heading${compact ? " shell-page-heading-compact" : ""}`} data-page-heading={page}>
      <div>
        <span className="shell-page-eyebrow">{phrase.eyebrow}</span>
        <h1>{phrase.title}</h1>
        {!compact && <p>{phrase.description}</p>}
      </div>
      {children}
    </header>
  );
}

/** A fresh phrase on each visit, with no movement while the page is in use. */
export function PageHeading(props: PageHeadingProps) {
  return <VisitHeading key={props.page} {...props} />;
}
