import { useEffect, useId, useState, type KeyboardEvent } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { ChevronLeft, ChevronRight, ImageOff, Pause, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { VehiclePortalMedia } from "@/lib/unifiedVehiclePortal";

type Props = { photos: VehiclePortalMedia[]; language: "ar" | "en"; title?: string };

function SlidePhoto({ photo, fallback, failedLabel, first }: { photo: VehiclePortalMedia; fallback: string; failedLabel: string; first: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className="overflow-hidden rounded-xl border bg-muted/30">
      <div className="grid aspect-[4/3] max-h-96 place-items-center sm:aspect-video">
        {failed ? (
          <p className="flex items-center gap-2 px-4 text-sm text-muted-foreground">
            <ImageOff aria-hidden="true" className="size-5 shrink-0" />
            {failedLabel}
          </p>
        ) : (
          <img
            src={photo.url}
            alt={photo.caption || fallback}
            className="h-full min-h-0 w-full object-contain"
            loading={first ? "eager" : "lazy"}
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setFailed(true)}
          />
        )}
      </div>
      {photo.caption && <figcaption className="break-words border-t p-2 text-sm">{photo.caption}</figcaption>}
    </figure>
  );
}

export default function VehiclePortalPhotoCarousel({ photos, language, title }: Props) {
  const headingId = useId();
  const ar = language === "ar";
  const direction = ar ? "rtl" : "ltr";
  const hasMultiple = photos.length > 1;
  const [viewport, carousel] = useEmblaCarousel({
    active: hasMultiple,
    direction,
    loop: true,
    breakpoints: { "(prefers-reduced-motion: reduce)": { duration: 0 } },
  });
  const [selected, setSelected] = useState(0);
  const [autoPlay, setAutoPlay] = useState(() => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const rotating = hasMultiple && autoPlay && !hovered && !focused;

  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!motion) return;
    const stopForReducedMotion = (event: MediaQueryListEvent) => {
      if (event.matches) setAutoPlay(false);
    };
    motion.addEventListener?.("change", stopForReducedMotion);
    return () => motion.removeEventListener?.("change", stopForReducedMotion);
  }, []);

  useEffect(() => {
    if (!carousel) return;
    const sync = () => setSelected(carousel.selectedScrollSnap());
    sync();
    carousel.on("select", sync).on("reInit", sync);
    return () => { carousel.off("select", sync).off("reInit", sync); };
  }, [carousel]);

  useEffect(() => {
    if (!carousel || !rotating) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      if (carousel.canScrollNext()) carousel.scrollNext();
      else carousel.scrollTo(0);
    }, 5500);
    return () => window.clearInterval(timer);
  }, [carousel, rotating, selected]);

  function move(next: boolean) {
    if (!carousel) return;
    setAutoPlay(false);
    if (next && carousel.canScrollNext()) carousel.scrollNext();
    else if (!next && carousel.canScrollPrev()) carousel.scrollPrev();
    else carousel.scrollTo(next ? 0 : photos.length - 1);
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (!hasMultiple || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    move(event.key === (ar ? "ArrowLeft" : "ArrowRight"));
  }

  if (!photos.length) return <p className="text-sm text-muted-foreground">{ar ? "لا توجد صور محفوظة لهذا النموذج." : "No photos are saved for this form."}</p>;

  const Previous = ar ? ChevronRight : ChevronLeft;
  const Next = ar ? ChevronLeft : ChevronRight;
  const Rotation = autoPlay ? Pause : Play;
  const rotationLabel = autoPlay
    ? ar ? "إيقاف عرض الصور التلقائي" : "Pause photo slideshow"
    : ar ? "تشغيل عرض الصور التلقائي" : "Play photo slideshow";
  const format = new Intl.NumberFormat(ar ? "ar-OM" : "en");
  const activeIndex = Math.min(selected, photos.length - 1);

  return (
    <section
      aria-labelledby={headingId}
      aria-roledescription={ar ? "معرض الصور المتحرك" : "carousel"}
      dir={direction}
      className="min-w-0 space-y-2"
      onKeyDown={navigate}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    >
      <h4 id={headingId} className="text-sm font-semibold">{title ?? (ar ? "صور حالة المركبة" : "Vehicle condition photos")}</h4>
      {hasMultiple && (
        <div className="flex items-center justify-between gap-2">
          <Button type="button" size="icon" variant="outline" className="size-11" aria-label={rotationLabel} onClick={() => setAutoPlay((value) => !value)}>
            <Rotation aria-hidden="true" className="size-4" />
          </Button>
          <p className="text-sm tabular-nums text-muted-foreground" role="status" aria-live={rotating ? "off" : "polite"}>
            {ar ? `الصورة ${format.format(activeIndex + 1)} من ${format.format(photos.length)}` : `Photo ${activeIndex + 1} of ${photos.length}`}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label={ar ? "الصورة السابقة" : "Previous photo"} onClick={() => move(false)}>
              <Previous aria-hidden="true" className="size-5" />
            </Button>
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label={ar ? "الصورة التالية" : "Next photo"} onClick={() => move(true)}>
              <Next aria-hidden="true" className="size-5" />
            </Button>
          </div>
        </div>
      )}
      <div ref={viewport} className="overflow-hidden rounded-xl">
        <div className="flex touch-pan-y touch-pinch-zoom" onPointerDown={() => setAutoPlay(false)}>
          {photos.map((photo, index) => {
            const label = ar ? `صورة حالة المركبة ${format.format(index + 1)}` : `Vehicle condition photo ${index + 1}`;
            return (
              <div key={photo.id} role="group" aria-label={label} aria-roledescription={ar ? "شريحة" : "slide"} aria-hidden={index !== activeIndex} className="min-w-0 flex-[0_0_100%]">
                <SlidePhoto key={photo.url} photo={photo} fallback={label} failedLabel={ar ? "تعذّر تحميل هذه الصورة." : "This photo could not be loaded."} first={index === 0} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
