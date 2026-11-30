import CoverPicksClient from "./CoverPicksClient";

export const metadata = {
  title: "Pick your covers",
  robots: { index: false },
};

export default function CoverPicksPage() {
  return <CoverPicksClient />;
}
