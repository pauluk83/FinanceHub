/**
 * The FinanceHub mark. The glass £ from the app icon is the logo on every
 * screen now, so the sidebar, sign-in, legal, portal and update cards cannot
 * drift from the icon on the desktop and the phone's home screen.
 *
 * `BASE_URL` keeps the path right in the hosted build (`/`) and in the iPhone
 * bundle, where the app is served from a relative directory.
 */
const LOGO = `${import.meta.env.BASE_URL}icon.svg`;

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <img src={LOGO} alt="" width={36} height={36} />
    </span>
  );
}
