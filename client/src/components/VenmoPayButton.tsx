import { Button } from "@/components/ui/button";
import { venmoPayUrl } from "@shared/shareLinks";

export default function VenmoPayButton({
  venmoUsername,
  amount,
  restaurantName,
  testId,
}: {
  venmoUsername: string;
  amount: number;
  restaurantName: string;
  testId: string;
}) {
  return (
    <Button
      className="w-full mt-1"
      onClick={() => {
        // Web link: opens the Venmo app when installed, venmo.com otherwise.
        window.location.href = venmoPayUrl(venmoUsername, amount, `Tab Splits - ${restaurantName || "Receipt"}`);
      }}
      data-testid={testId}
    >
      Pay @{venmoUsername} on Venmo
    </Button>
  );
}
