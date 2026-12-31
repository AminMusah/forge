import type { Metadata } from "next";

import { SharedModelPage } from "@/components/sharing/shared-model-page";

type Props = { params: Promise<{ owner: string; model: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { owner, model } = await params;
  const title = `${model} by ${owner}`;
  const description = "Run this model in your browser. No install, no account.";
  // The address is all the server reads: it doesn't ask Hugging Face about the model.
  const card = `/p/card?${new URLSearchParams({ model })}`;
  return {
    title,
    description,
    openGraph: { title, description, images: [{ url: card, width: 1200, height: 630, alt: "A model shared from Forge" }] },
    twitter: { card: "summary_large_image", title, description, images: [card] },
  };
}

export default async function Page({ params }: Props) {
  const { owner, model } = await params;
  return <SharedModelPage key={`${owner}/${model}`} repo={`${owner}/${model}`} />;
}
