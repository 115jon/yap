import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/IconButton";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { ThemePicker } from "./settings/ThemePicker";

const TITLE = "Preview theme";
const DESCRIPTION = "Switch themes and see the current screen update live.";

interface ThemePreviewSidebarProps {
  open: boolean;
  /** Escape, back, the close button and "Back to settings" all land here. */
  onBackToSettings: () => void;
  /** Force one form (fixtures, tests). */
  forceMode?: "sheet" | "drawer";
}

/**
 * Live theme preview (design-system 12.10): a right side sheet on desktop, a
 * bottom drawer on phones so the app stays visible above it. Neither dims the
 * page; seeing the app in the new theme is the point.
 */
export default function ThemePreviewSidebar({
  open,
  onBackToSettings,
  forceMode,
}: ThemePreviewSidebarProps) {
  const isMobile = useIsMobile();
  const drawer = forceMode ? forceMode === "drawer" : isMobile;
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) onBackToSettings();
  };

  const closeButton = (
    <IconButton
      icon="close"
      size="sm"
      variant="muted"
      aria-label="Close preview"
      onClick={onBackToSettings}
    />
  );
  const backButton = (
    <Button
      type="button"
      variant="secondary"
      className="w-full"
      onClick={onBackToSettings}
    >
      <Icon name="chevronLeft" size="sm" />
      Back to settings
    </Button>
  );

  if (drawer) {
    return (
      <Drawer open={open} onOpenChange={handleOpenChange}>
        <DrawerContent hideOverlay aria-label={TITLE}>
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
            <DrawerTitle className="min-w-0 flex-1 truncate text-ui-md font-semibold">
              {TITLE}
            </DrawerTitle>
          </div>
          <DrawerDescription className="sr-only">
            {DESCRIPTION}
          </DrawerDescription>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 custom-scrollbar">
            <ThemePicker />
          </div>
          <div className="shrink-0 px-4 pt-2">{backButton}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="right" hideOverlay aria-label={TITLE}>
        <SheetHeader>
          <SheetTitle>{TITLE}</SheetTitle>
          {closeButton}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 custom-scrollbar">
          <SheetDescription className="mb-4">{DESCRIPTION}</SheetDescription>
          <ThemePicker />
        </div>
        <SheetFooter className="border-t border-line">{backButton}</SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
