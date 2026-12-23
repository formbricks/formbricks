interface ContentLayoutProps {
  headline: string;
  description: string;
  children?: React.ReactNode;
}

/**
 * What an invite screen says and offers, inside the auth card. The page renders the card (`FormWrapper`)
 * around it: that is a server component, and the accept step that also uses this one runs in the browser.
 */
export const ContentLayout = ({ headline, description, children }: Readonly<ContentLayoutProps>) => {
  return (
    <>
      <h1 className="mb-4 text-center text-lg leading-7 font-semibold text-balance text-slate-900">
        {headline}
      </h1>
      <p className="text-center text-sm text-pretty text-slate-700">{description}</p>
      {children && <div className="mt-6 space-y-2">{children}</div>}
    </>
  );
};
