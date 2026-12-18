// Сторони флаєра для друкарні (верстка — flyer.css). Окремий файл, бо page.tsx не може експортувати компоненти.

import type { ReactNode } from "react";

export function FrontSide() {
  return (
    <section className="fl-page fl-front">
      <div className="fl-abs fl-brand">
        <b>HOME OF BEAUTY</b>
        <small>HAIR SALON • LVIV</small>
      </div>
      <div className="fl-abs fl-ccc">
        COLOUR
        <br />
        CUT
        <br />
        CARE
      </div>
      <div className="fl-abs fl-headline">
        Your beauty
        <br />
        experience<i>in Lviv</i>
      </div>
      <div className="fl-abs fl-perks">
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01" /></svg>
          Same-day
          <br />
          appointments
        </div>
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.6-4.9A8.5 8.5 0 1 1 21 11.5z" /></svg>
          English-
          <br />
          speaking
          <br />
          stylists
        </div>
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><rect x="2.5" y="5" width="19" height="14" rx="2" /><path d="M2.5 10h19M15 15h3" /></svg>
          Price agreed
          <br />
          before
          <br />
          we start
        </div>
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><path d="M10.5 13.5 3 11l1.5-1.5 8 .5 5-5c1-1 2.6-1.3 3.3-.6s.4 2.3-.6 3.3l-5 5 .5 8L14.2 22l-2.5-7.5-3.7 3.7.3 2.3-1.3 1.3-1.6-3.2-3.2-1.6 1.3-1.3 2.3.3z" /></svg>
          Fits your
          <br />
          travel
          <br />
          schedule
        </div>
      </div>
      <div className="fl-abs fl-snap">
        <b>
          Snap your hair, <i>get your price</i>
        </b>
        <span>
          Send a photo of your hair — <strong>get your price on WhatsApp</strong>
        </span>
      </div>
      <div className="fl-abs fl-extras">
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><path d="M4 9h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zM17 11h1.5a2.5 2.5 0 0 1 0 5H16.5M8 3c-1 1.5 1 2.5 0 4M12 3c-1 1.5 1 2.5 0 4" /></svg>
          <span>
            <b>Short on time?</b> Breakfast, lunch or dinner from the café next door — we&apos;ll order it to your chair.
          </span>
        </div>
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><path d="M5 16V11l2-5h10l2 5v5M3 16h18v2H3zM5 11h14M7 18v2M17 18v2" /><circle cx="7.5" cy="13.5" r=".6" /><circle cx="16.5" cy="13.5" r=".6" /></svg>
          <span>
            <b>Not sure how to find us?</b> We&apos;ll book you a taxi.
          </span>
        </div>
      </div>
    </section>
  );
}

const WA_ICON = (
  <>
    <path d="M20.5 11.6a8.5 8.5 0 0 1-12.5 7.5L3.5 20.5l1.4-4.3A8.5 8.5 0 1 1 20.5 11.6z" />
    <path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.6-2-1-1 .8c-1-.4-2.3-1.7-2.7-2.7l.8-1-1-2z" />
  </>
);

// Ціни — як у затвердженому макеті (₴ основні, € орієнтовно за робочим курсом)
const PRICES: Array<{ icon: ReactNode; name: string; note?: string; price: string }> = [
  { icon: <path d="M4 20c4-5 2-11 6-16M9 20c4-5 2-11 6-16M14 20c4-5 2-11 6-16" />, name: "AirTouch", note: "soft blonde", price: "from 7 500 ₴|≈ €147" },
  { icon: <path d="M10 3l1.6 4.9L16.5 9.5l-4.9 1.6L10 16l-1.6-4.9L3.5 9.5l4.9-1.6zM18 14l.8 2.2 2.2.8-2.2.8L18 20l-.8-2.2-2.2-.8 2.2-.8z" />, name: "Toning & gloss", price: "from 3 600 ₴|≈ €71" },
  { icon: <path d="M14 4l6 6-3 3-6-6zM11 7l-7 7c-1 1-1 2.5 0 3.5l2.5 2.5c1 1 2.5 1 3.5 0l7-7M6 15l3 3" />, name: "Root colour", price: "from 3 000 ₴|≈ €59" },
  { icon: <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />, name: "Keratin straightening", price: "from 5 000 ₴|≈ €98" },
  { icon: <path d="M5 21c3-6 1-12 4-18M10 21c3-6 1-12 4-18M15 21c3-6 1-12 4-18M3 9h18" />, name: "Hair extensions", note: "tape-in", price: "from 6 000 ₴|≈ €118" },
  { icon: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.5 7.5 20 18M8.5 16.5 20 6" /></>, name: "Women's haircut", price: "from 1 200 ₴|≈ €24" },
];

export function BackSide({ sourceId, qrNumber, qrSrc }: { sourceId: string; qrNumber: number; qrSrc?: string }) {
  return (
    <section className="fl-page fl-back">
      <div className="fl-abs fl-title">
        <span>
          Hair <i>Services</i>
        </span>
      </div>
      <div className="fl-abs fl-prices">
        {PRICES.map((p) => {
          const [main, eur] = p.price.split("|");
          return (
            <div className="fl-row" key={p.name}>
              <svg className="fl-i fl-ic" viewBox="0 0 24 24">{p.icon}</svg>
              <span>
                {p.name} {p.note ? <small>· {p.note}</small> : null}
              </span>
              <b>
                {main} <em>({eur})</em>
              </b>
            </div>
          );
        })}
      </div>
      <div className="fl-abs fl-note">Prices in Ukrainian hryvnia (₴). € amounts are approximate. Final price depends on hair length.</div>
      <div className="fl-abs fl-ba">
        <figure>
          <div className="fl-photo fl-before" />
          <figcaption>BEFORE</figcaption>
        </figure>
        <figure>
          <div className="fl-photo fl-after" />
          <figcaption>AFTER</figcaption>
        </figure>
        <div className="fl-arrow">
          <svg className="fl-i" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </div>
      </div>
      <div className="fl-abs fl-visit">
        <svg className="fl-i fl-heart" viewBox="0 0 32 24"><path d="M2 20c6 0 9-2 12-5M16 21s-7-5-7-10a3.5 3.5 0 0 1 7-1 3.5 3.5 0 0 1 7 1c0 5-7 10-7 10zM18 20c5 1 9 0 12-3" /></svg>
        Visit Lviv.
        <br />
        Leave
        <br />
        Beautiful.
      </div>
      <div className="fl-abs fl-qr">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qrSrc ?? `/api/admin/direct/lead-sources/qr?id=${encodeURIComponent(sourceId)}`} alt={`QR ${qrNumber}`} />
      </div>
      <div className="fl-abs fl-book">
        <svg className="fl-i fl-wa" viewBox="0 0 24 24">{WA_ICON}</svg>
        <b>
          Book on
          <br />
          WhatsApp
        </b>
        <span>
          <svg className="fl-i" viewBox="0 0 30 14"><path d="M28 3C20 1 10 3 3 10M3 10l1-5M3 10l5 0" /></svg>
          Scan the code
        </span>
      </div>
      <div className="fl-abs fl-info">
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>
          <span>
            <b>1 Shpytalna St, Lviv</b>
            <br />
            Magnus Shopping Centre, 3rd floor
            <br />
            We&apos;ll book you a taxi
          </span>
        </div>
        <div>
          <svg className="fl-i fl-ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v5h4" /></svg>
          <span>
            <b>10:00 – 20:00</b>
            <br />
            every day
          </span>
        </div>
      </div>
      <div className="fl-abs fl-phone">
        <svg className="fl-i" viewBox="0 0 24 24">{WA_ICON}</svg>+380 93 00 07 800
        {/* Номер салону — лише WhatsApp (Direct-менеджер англійською); звичайні дзвінки приймає адміністратор без англійської */}
        <small>WhatsApp only · chat &amp; calls</small>
      </div>
      <div className="fl-abs fl-map">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/flyer/map.svg" alt="Map" />
      </div>
    </section>
  );
}
