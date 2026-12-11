import { redirect } from "next/navigation";

/** There is no zone index: zones are listed at the top of the bins page. */
export default function ZonesIndexPage() {
  redirect("/master-data/bins");
}
