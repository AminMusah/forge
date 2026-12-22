import type { Metadata } from "next";
import { Geist, Geist_Mono, Raleway } from "next/font/google";
import "./globals.css";
import { policy } from "@/lib/deployment/server";
import { cn } from "@/lib/utils";
import { RunSharingNotice } from "@/components/benchmark/run-sharing-notice";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { ModalProvider } from "@/components/modals/modal-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { HydrationGate } from "@/components/hydration-gate";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Analytics } from "@vercel/analytics/next";

const raleway = Raleway({ subsets: ["latin"], variable: "--font-sans" });

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Absolute base for the generated OG image — without it the card resolves to
  // a relative path and most scrapers drop it.
  metadataBase: new URL("https://modelplayground.dev"),
  title: "Forge",
  description:
    "Test open models without the setup. Run Hugging Face models on your GPU, in the browser.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      {...policy.pageAttributes}
      suppressHydrationWarning
      className={cn(
        "h-full",
        "antialiased",
        geistSans.variable,
        geistMono.variable,
        "font-sans",
        raleway.variable,
      )}
    >
      <body className="min-h-full flex flex-col">
        {/* Dark by default rather than "system": Forge is a dark product — the
            playground iframe hardcodes a dark shell (lib/playground/iframe.ts)
            and the generated UIs are prompted for one, so a light-mode OS would
            otherwise frame dark content in a light chrome. `enableSystem` stays
            on, so "System" is still a choice the toggle offers — just not the
            one a first-time visitor lands on. */}
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem
          disableTransitionOnChange
        >
          {/* Not at the bottom, where an error about a reply covered the Send button. */}
          <Toaster position="top-right" />
          <HydrationGate />
          {/* App-wide so the delay group spans every tooltip in the shell —
              the composer toolbar and the sidebar share one timer. */}
          <TooltipProvider>
            <SidebarProvider>
              <ModalProvider />
              <AppSidebar benchmark={policy.leaderboardUrl !== null} />
              <div className="h-svh overflow-hidden lg:p-stack-xs pl-0 w-full">
                <div className="lg:border lg:rounded-lg overflow-hidden flex flex-col items-center justify-start bg-background h-full w-full">
                  <header className="w-full flex items-center gap-2 border-b px-4 h-10 shrink-0">
                    <SidebarTrigger />
                  </header>
                  <RunSharingNotice />
                  <div className="overflow-auto w-full min-h-0 flex-1">
                    {children}
                  </div>
                </div>
              </div>
            </SidebarProvider>
          </TooltipProvider>
        </ThemeProvider>
        <Analytics />
      </body>
    </html>
  );
}
