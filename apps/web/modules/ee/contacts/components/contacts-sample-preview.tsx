import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";

// Sample contacts for the Contacts upsell's picture of the page. Data, not copy: the attribute keys are
// written the way people name them in a real directory, so they stay as they are in every language.
const SAMPLE_CONTACTS = [
  { name: "Lena Hoffmann", emailLocalPart: "lena", country: "DE", plan: "business" },
  { name: "Marco Rossi", emailLocalPart: "marco", country: "IT", plan: "starter" },
  { name: "Priya Shah", emailLocalPart: "priya", country: "IN", plan: "business" },
  { name: "Tom Becker", emailLocalPart: "tom", country: "DE", plan: "trial" },
  { name: "Ana García", emailLocalPart: "ana", country: "ES", plan: "starter" },
] as const;

const SAMPLE_ATTRIBUTE_KEYS = ["country", "plan"] as const;

/** The Contacts table as it looks with contacts in it, for UpsellCard's `preview`. */
export const ContactsSamplePreview = ({
  nameLabel,
  emailLabel,
}: {
  readonly nameLabel: string;
  readonly emailLabel: string;
}) => (
  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{nameLabel}</TableHead>
          <TableHead>{emailLabel}</TableHead>
          {SAMPLE_ATTRIBUTE_KEYS.map((key) => (
            <TableHead key={key}>{key}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {SAMPLE_CONTACTS.map((contact) => (
          <TableRow key={contact.emailLocalPart}>
            <TableCell className="font-medium text-slate-800">{contact.name}</TableCell>
            {/* Keep sample addresses out of a single HTML text node so Cloudflare's email
                obfuscation cannot rewrite them before React hydrates the preview. */}
            <TableCell>
              <span>{contact.emailLocalPart}</span>@northwind.example
            </TableCell>
            {SAMPLE_ATTRIBUTE_KEYS.map((key) => (
              <TableCell key={key}>{contact[key]}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
);
