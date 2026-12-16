import type { Prisma } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getDisplayCountByContactId } from "@/lib/display/service";
import { getResponseCountByContactId } from "@/lib/response/service";
import { getLocale } from "@/lingodotdev/language";
import { getTranslate } from "@/lingodotdev/server";
import { getContactAttributesWithKeyInfo } from "@/modules/ee/contacts/lib/contact-attributes";
import { getContactInWorkspace } from "@/modules/ee/contacts/lib/contacts";
import { formatAttributeValue } from "@/modules/ee/contacts/lib/format-attribute-value";
import { getContactAttributeDataTypeIcon } from "@/modules/ee/contacts/utils";
import { IdBadge } from "@/modules/ui/components/id-badge";

interface AttributesSectionProps {
  contactId: string;
  workspaceId: string;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
}

export const AttributesSection = async ({
  contactId,
  workspaceId,
  visibleSurveyWhere,
}: Readonly<AttributesSectionProps>) => {
  const t = await getTranslate();
  const [locale, contact, attributesWithKeyInfo] = await Promise.all([
    getLocale(),
    getContactInWorkspace(contactId, workspaceId),
    getContactAttributesWithKeyInfo(contactId, workspaceId),
  ]);

  if (!contact) {
    throw new ResourceNotFoundError(t("common.contact"), contactId);
  }

  const [numberOfResponses, numberOfDisplays] = await Promise.all([
    getResponseCountByContactId(contactId, workspaceId, visibleSurveyWhere),
    getDisplayCountByContactId(contactId, workspaceId, visibleSurveyWhere),
  ]);

  const systemAttributes = attributesWithKeyInfo
    .filter((attr) => attr.type === "default")
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an attribute with an empty name sorts by its key
    .sort((a, b) => (a.name || a.key).localeCompare(b.name || b.key));

  const customAttributes = attributesWithKeyInfo
    .filter((attr) => attr.type === "custom")
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an attribute with an empty name sorts by its key
    .sort((a, b) => (a.name || a.key).localeCompare(b.name || b.key));

  const renderAttributeValue = (attr: (typeof attributesWithKeyInfo)[number]) => {
    if (!attr.value) {
      return <span className="text-slate-300">{t("workspace.contacts.not_provided")}</span>;
    }

    // Special handling for userId to show IdBadge
    if (attr.key === "userId") {
      return <IdBadge id={attr.value} />;
    }

    return formatAttributeValue(attr.value, attr.dataType, locale);
  };

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-bold text-slate-700">{t("workspace.contacts.system_attributes")}</h2>

      {systemAttributes.map((attr) => (
        <div key={attr.key}>
          <dt className="flex items-center gap-2 text-sm font-medium text-slate-500">
            <span className="text-slate-400">{getContactAttributeDataTypeIcon(attr.dataType)}</span>
            {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an attribute with an empty name shows its key */}
            <span>{attr.name || attr.key}</span>
          </dt>
          <dd className="ph-no-capture mt-1 text-sm text-slate-900">{renderAttributeValue(attr)}</dd>
        </div>
      ))}

      <div>
        <dt className="flex items-center gap-2 text-sm font-medium text-slate-500">
          <span className="text-slate-400">{getContactAttributeDataTypeIcon("string")}</span>
          <span>contactId</span>
        </dt>
        <dd className="ph-no-capture mt-1 text-sm text-slate-900">{contact.id}</dd>
      </div>

      {customAttributes.length > 0 && (
        <>
          <hr />
          <h2 className="text-lg font-bold text-slate-700">{t("workspace.contacts.custom_attributes")}</h2>
          {customAttributes.map((attr) => (
            <div key={attr.key}>
              <dt className="flex items-center gap-2 text-sm font-medium text-slate-500">
                <span className="text-slate-400">{getContactAttributeDataTypeIcon(attr.dataType)}</span>
                {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an attribute with an empty name shows its key */}
                <span>{attr.name || attr.key}</span>
              </dt>
              <dd className="mt-1 text-sm text-slate-900">{renderAttributeValue(attr)}</dd>
            </div>
          ))}
        </>
      )}

      <hr />

      <div>
        <dt className="text-sm font-medium text-slate-500">{t("common.responses")}</dt>
        <dd className="mt-1 text-sm text-slate-900">{numberOfResponses}</dd>
      </div>

      <div>
        <dt className="text-sm font-medium text-slate-500">{t("workspace.contacts.displays")}</dt>
        <dd className="mt-1 text-sm text-slate-900">{numberOfDisplays}</dd>
      </div>
    </div>
  );
};
