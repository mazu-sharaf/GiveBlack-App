import { cn } from "@/lib/utils";

type Props = {
  className?: string;
  subtitle?: string;
  priority?: boolean;
  align?: "left" | "center";
};

export function GiveBlackLogo({ className, subtitle, priority, align = "left" }: Props) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1",
        align === "center" ? "items-center text-center" : "items-start",
        className
      )}
    >
      <img
        src={`${import.meta.env.BASE_URL}giveblack-wordmark-dark.png`}
        alt="GiveBlack"
        width={168}
        height={40}
        fetchPriority={priority ? "high" : undefined}
        className="h-8 w-auto max-w-[min(168px,52vw)] object-contain object-left"
      />
      {subtitle ? <p className="text-[11px] leading-tight text-[#a7acb1]">{subtitle}</p> : null}
    </div>
  );
}
