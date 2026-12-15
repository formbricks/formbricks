import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";

// Sample contacts for the Contacts upsell's picture of the page. Data, not copy: the attribute keys are
// written the way people name them in a real directory, so they stay as they are in every language.
const SAMPLE_CONTACTS = [
  { name: "Lena Hoffmann", email: "lena@northwind.example", country: "DE", plan: "business" },
  { name: "Marco Rossi", email: "marco@northwind.example", country: "IT", plan: "starter" },
  { name: "Priya Shah", email: "priya@northwind.example", country: "IN", plan: "business" },
  { name: "Tom Becker", email: "tom@northwind.example", country: "DE", plan: "trial" },
  { name: "Ana García", email: "ana@northwind.example", country: "ES", plan: "starter" },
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
          <TableRow key={contact.email}>
            <TableCell className="font-medium text-slate-800">{contact.name}</TableCell>
            <TableCell>{contact.email}</TableCell>
            {SAMPLE_ATTRIBUTE_KEYS.map((key) => (
              <TableCell key={key}>{contact[key]}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
);
