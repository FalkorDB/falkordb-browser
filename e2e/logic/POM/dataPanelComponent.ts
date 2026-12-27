/* eslint-disable prefer-destructuring */
/* eslint-disable @typescript-eslint/no-shadow */
/* eslint-disable no-plusplus */
/* eslint-disable no-await-in-loop */
/* eslint-disable arrow-body-style */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Locator } from "@playwright/test";
import {
  interactWhenVisible,
  waitForElementToBeVisible,
  waitForElementToNotBeVisible,
} from "@/e2e/infra/utils";
import type { ValueType } from "@/lib/graphValues";
import GraphPage from "./graphPage";

/** Every value type the data panel edits as text, i.e. all but the switch. */
type TextValueType = Exclude<ValueType, "boolean">;

export default class DataPanel extends GraphPage {
  public get errorDescription(): Locator {
    return this.errorToast.getByTestId("toast-description");
  }

  private get dataPanel(): Locator {
    return this.page.getByTestId("DataPanel");
  }

  // CLOSE
  private get dataPanelClose(): Locator {
    return this.page.getByTestId("DataPanelClose");
  }

  // COUNT
  private get dataPanelAttributesCount(): Locator {
    return this.page.getByTestId("DataPanelAttributesCount").locator("span");
  }

  // LABEL
  private get dataPanelLabel(): Locator {
    return this.page.getByTestId("DataPanelLabel");
  }

  dataPanelLabelByName(label: string): Locator {
    return this.page.getByTestId(`DataPanelLabel${label}`);
  }

  // REMOVE LABEL
  private get dataPanelRemoveLabelByLabel(): (label: string) => Locator {
    return (label: string) =>
      this.page.getByTestId(`DataPanelRemoveLabel${label}`);
  }

  private get dataPanelRemoveLabelButtonConfirm(): Locator {
    return this.page.getByTestId("removeLabelButton");
  }

  // ADD LABEL
  private get dataPanelAddLabel(): Locator {
    return this.page.getByTestId("DataPanelAddLabel");
  }

  private get dataPanelAddLabelInput(): Locator {
    return this.page.getByTestId("addLabelInput");
  }

  private get dataPanelAddLabelButton(): Locator {
    return this.page.getByTestId("addLabelButton");
  }

  private get dataPanelAddLabelCancel(): Locator {
    return this.page.getByTestId("DataPanelAddLabelCancel");
  }

  private get dataPanelAttribute(): (key: string) => Locator {
    return (key: string) => this.page.getByTestId(`DataPanelAttribute${key}`);
  }

  // SET ATTRIBUTE
  private get dataPanelValueSetAttribute(): Locator {
    return this.page.getByTestId("DataPanelValueSetAttribute");
  }

  private get dataPanelSetAttribute(): Locator {
    return this.page.getByTestId("DataPanelSetAttribute");
  }

  private get dataPanelSetAttributeValue(): Locator {
    return this.page.getByTestId("DataPanelSetAttributeValue");
  }

  private get dataPanelSetAttributeConfirm(): Locator {
    return this.page.getByTestId("DataPanelSetAttributeConfirm");
  }

  private get dataPanelSetAttributeCancel(): Locator {
    return this.page.getByTestId("DataPanelSetAttributeCancel");
  }

  // ADD ATTRIBUTE
  private get dataPanelAddAttribute(): Locator {
    return this.page.getByTestId("DataPanelAddAttribute");
  }

  private get dataPanelAddAttributeConfirm(): Locator {
    return this.page.getByTestId("DataPanelAddAttributeConfirm");
  }

  private get dataPanelAddAttributeCancel(): Locator {
    return this.page.getByTestId("DataPanelAddAttributeCancel");
  }

  private get dataPanelAddAttributeKey(): Locator {
    return this.page.getByTestId("DataPanelAddAttributeKey");
  }

  private get dataPanelAddAttributeValue(): Locator {
    return this.page.getByTestId("DataPanelAddAttributeValue");
  }

  // DELETE ATTRIBUTE
  private get dataPanelDeleteAttribute(): Locator {
    return this.page.getByTestId("DataPanelDeleteAttribute");
  }

  private get dataPanelDeleteAttributeConfirm(): Locator {
    return this.page.getByTestId("DataPanelDeleteAttributeConfirm");
  }

  private get dataPanelDeleteAttributeCancel(): Locator {
    return this.page.getByTestId("DataPanelDeleteAttributeCancel");
  }

  // GET ATTRIBUTE
  private attributeValue(type: string): Locator {
    return this.page.getByTestId(`DataPanelAttribute${type}`);
  }

  async getContentDataPanelAttributesCount(): Promise<number> {
    const content = await interactWhenVisible(
      this.dataPanelAttributesCount,
      (el) => el.textContent(),
      "Data Panel Attributes Count"
    );
    return Number(content ?? "0");
  }

  async isVisibleDataPanel(): Promise<boolean> {
    const isVisible = await waitForElementToBeVisible(this.dataPanel);
    return isVisible;
  }

  async isVisibleLabel(label: string): Promise<boolean> {
    const isVisible = await waitForElementToBeVisible(
      this.dataPanelLabelByName(label)
    );
    return isVisible;
  }

  async isVisibleAttribute(key: string): Promise<boolean> {
    const isVisible = await waitForElementToBeVisible(
      this.dataPanelAttribute(key)
    );
    return isVisible;
  }

  async hoverDataPanelLabel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelLabel,
      (el) => el.hover(),
      "Data Panel Label"
    );
  }

  async hoverDataPanelAttribute(key: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAttribute(key),
      (el) => el.hover(),
      "Data Panel Attribute"
    );
  }

  async fillDataPanelAddLabelInput(label: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddLabelInput,
      (el) => el.fill(label),
      "Data Panel Add Label Input"
    );
  }

  async fillDataPanelAddAttributeKey(key: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttributeKey,
      (el) => el.fill(key),
      "Data Panel Add Attribute Key"
    );
  }

  async fillDataPanelAddAttributeValue(value: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttributeValue,
      (el) => el.fill(value),
      "Data Panel Add Attribute Value"
    );
  }

  async fillDataPanelSetAttributeValue(value: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelSetAttributeValue,
      (el) => el.fill(value),
      "Data Panel Set Attribute Value"
    );
  }

  async getDataPanelSetAttributeValue(): Promise<string> {
    return interactWhenVisible(
      this.dataPanelSetAttributeValue,
      (el) => el.inputValue(),
      "Data Panel Set Attribute Value"
    );
  }

  async clickDataPanelClose(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelClose,
      (el) => el.click(),
      "Data Panel Close"
    );
  }

  async clickDataPanelRemoveLabelByLabel(label: string): Promise<void> {
    await interactWhenVisible(
      this.dataPanelRemoveLabelByLabel(label),
      (el) => el.click(),
      "Data Panel Remove Label"
    );
  }

  async clickDataPanelAddLabel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddLabel,
      (el) => el.click(),
      "Data Panel Add Label"
    );
  }

  async clickDataPanelAddLabelConfirm(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddLabelButton,
      (el) => el.click(),
      "Data Panel Add Label Confirm"
    );
  }

  async clickDataPanelRemoveLabelConfirm(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelRemoveLabelButtonConfirm,
      (el) => el.click(),
      "Data Panel Add Label Confirm"
    );
  }

  async clickDataPanelAddLabelCancel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddLabelCancel,
      (el) => el.click(),
      "Data Panel Add Label Cancel"
    );
  }

  async clickDataPanelAddAttribute(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttribute,
      (el) => el.click(),
      "Data Panel Add Attribute"
    );
  }

  async clickDataPanelAddAttributeValue(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttributeValue,
      (el) => el.click(),
      "Data Panel Add Attribute Value"
    );
  }

  async isCheckedDataPanelAddAttributeValue(): Promise<boolean> {
    return interactWhenVisible(
      this.dataPanelAddAttributeValue,
      async (el) => (await el.getAttribute("data-state") || "") === "checked",
      "Data Panel Add Attribute Value"
    );
  }

  async clickDataPanelAddAttributeConfirm(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttributeConfirm,
      (el) => el.click(),
      "Data Panel Add Attribute Confirm"
    );
  }

  async clickDataPanelAddAttributeCancel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelAddAttributeCancel,
      (el) => el.click(),
      "Data Panel Add Attribute Cancel"
    );
  }

  async clickDataPanelValueSetAttribute(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelValueSetAttribute,
      (el) => el.click(),
      "Data Panel Value Set Attribute"
    );
  }

  async clickDataPanelSetAttribute(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelSetAttribute,
      (el) => el.click(),
      "Data Panel Set Attribute"
    );
  }

  async clickDataPanelSetAttributeValue(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelSetAttributeValue,
      (el) => el.click(),
      "Data Panel Set Attribute Value"
    );
  }

  async isCheckedDataPanelSetAttributeValue(): Promise<boolean> {
    return interactWhenVisible(
      this.dataPanelSetAttributeValue,
      async (el) => ((await el.getAttribute("data-state")) || "") === "checked",
      "Data Panel Set Attribute Value"
    );
  }

  async clickDataPanelSetAttributeConfirm(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelSetAttributeConfirm,
      (el) => el.click(),
      "Data Panel Set Attribute Confirm"
    );
  }

  async clickDataPanelSetAttributeCancel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelSetAttributeCancel,
      (el) => el.click(),
      "Data Panel Set Attribute Cancel"
    );
  }

  /**
   * Confirm only exists while a row is being edited, so its presence is what
   * "the editor is open" means.
   */
  async isEditingAttribute(): Promise<boolean> {
    return waitForElementToBeVisible(this.dataPanelSetAttributeConfirm);
  }

  async isNotEditingAttribute(): Promise<boolean> {
    return waitForElementToNotBeVisible(this.dataPanelSetAttributeConfirm);
  }

  async clickDataPanelDeleteAttribute(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelDeleteAttribute,
      (el) => el.click(),
      "Data Panel Delete Attribute"
    );
  }

  async clickDataPanelDeleteAttributeConfirm(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelDeleteAttributeConfirm,
      (el) => el.click(),
      "Data Panel Delete Attribute Confirm"
    );
  }

  async clickDataPanelDeleteAttributeCancel(): Promise<void> {
    await interactWhenVisible(
      this.dataPanelDeleteAttributeCancel,
      (el) => el.click(),
      "Data Panel Delete Attribute Cancel"
    );
  }

  async getAttributeValueByName(attribute: string): Promise<string | null> {
    return interactWhenVisible(
      this.attributeValue(attribute),
      (el) => el.textContent(),
      `Data Panel Attribute Value ${attribute}`
    );
  }

  async getAttributeValue(key: string): Promise<string | null> {
    const value = await interactWhenVisible(
      this.dataPanelAttribute(key),
      (el) => el.textContent(),
      `Data Panel Attribute ${key}`
    );
    return value ? value.trim() : null;
  }

  async clickUnDoButtonInToast(): Promise<void> {
    await interactWhenVisible(
      this.toastUnDoButton,
      (el) => el.click(),
      `Toast UnDo Button}`
    );
  }

  async isAttributeValueByNameVisible(attribute: string): Promise<boolean> {
    return this.attributeValue(attribute).isVisible();
  }

  async closeDataPanel(): Promise<void> {
    await this.clickDataPanelClose();
  }

  async removeLabel(label: string): Promise<void> {
    await this.clickDataPanelRemoveLabelByLabel(label);
    await this.clickDataPanelRemoveLabelConfirm();
    await waitForElementToNotBeVisible(this.dataPanelRemoveLabelByLabel(label));
  }

  async addLabel(label: string, hasLabel = true): Promise<void> {
    if (hasLabel) {
      await this.hoverDataPanelLabel();
    }

    await this.clickDataPanelAddLabel();
    await this.fillDataPanelAddLabelInput(label);
    await this.clickDataPanelAddLabelConfirm();
  }

  async getAttributesCount(): Promise<number> {
    const count = await this.getContentDataPanelAttributesCount();
    return count;
  }

  async getLabel(label: string): Promise<string> {
    const labelValue = await this.dataPanelLabelByName(label).textContent();
    return labelValue ? labelValue.trim() : "";
  }

  async setAttribute(
    key: string,
    value: string,
    type: TextValueType
  ): Promise<void>;
  async setAttribute(
    key: string,
    value: boolean,
    type: "boolean"
  ): Promise<void>;
  async setAttribute(
    key: string,
    value: string | boolean,
    type: TextValueType | "boolean"
  ): Promise<void> {
    await this.hoverDataPanelAttribute(key);
    await this.clickDataPanelSetAttribute();
    await this.clickSelect("Type");
    await this.clickSelectItem(type, "Type");

    if (type === "boolean") {
      if ((await this.isCheckedDataPanelSetAttributeValue()) !== value)
        await this.clickDataPanelSetAttributeValue();
    } else {
      await this.fillDataPanelSetAttributeValue(value as string);
    }

    await this.clickDataPanelSetAttributeConfirm();
    await waitForElementToNotBeVisible(this.dataPanelSetAttributeConfirm);
  }

  async addAttribute(
    key: string,
    value: string,
    type: TextValueType
  ): Promise<void>;
  async addAttribute(
    key: string,
    value: boolean,
    type: "boolean"
  ): Promise<void>;
  async addAttribute(
    key: string,
    value: string | boolean,
    type: TextValueType | "boolean"
  ): Promise<void> {
    await this.clickDataPanelAddAttribute();
    await this.fillDataPanelAddAttributeKey(key);
    await this.clickSelect("Type");
    await this.clickSelectItem(type, "Type");
    if (type === "boolean") {
      if (await this.isCheckedDataPanelAddAttributeValue() !== value) await this.clickDataPanelAddAttributeValue()
    } else {
      await this.fillDataPanelAddAttributeValue(value as string);
    }
    await this.clickDataPanelAddAttributeConfirm();
    await waitForElementToNotBeVisible(this.dataPanelAddAttributeConfirm);
  }

  /** The "Show more" / "Show less" toggle under a value too long for three lines. */
  public get dataPanelValueToggle(): Locator {
    return this.dataPanel.getByRole("button", { name: /^Show (more|less)$/ });
  }

  async pressInDataPanelSetAttributeValue(key: string): Promise<void> {
    await interactWhenVisible(this.dataPanelSetAttributeValue, (el) => el.press(key), `Data Panel Set Attribute Value ${key}`);
  }

  async pressInDataPanelAddAttributeKey(key: string): Promise<void> {
    await interactWhenVisible(this.dataPanelAddAttributeKey, (el) => el.press(key), `Data Panel Add Attribute Key ${key}`);
  }

  async pressInDataPanelAddAttributeValue(key: string): Promise<void> {
    await interactWhenVisible(this.dataPanelAddAttributeValue, (el) => el.press(key), `Data Panel Add Attribute Value ${key}`);
  }

  /** The add row's confirm only exists while a new attribute is being typed. */
  async isAddingAttribute(): Promise<boolean> {
    return waitForElementToBeVisible(this.dataPanelAddAttributeConfirm);
  }

  async isNotAddingAttribute(): Promise<boolean> {
    return waitForElementToNotBeVisible(this.dataPanelAddAttributeConfirm);
  }

  async selectDataPanelValueType(type: ValueType): Promise<void> {
    await this.clickSelect("Type");
    await this.clickSelectItem(type, "Type");
  }

  async clickDataPanelValueToggle(): Promise<void> {
    await interactWhenVisible(this.dataPanelValueToggle, (el) => el.click(), "Data Panel Value Toggle");
  }

  async pressDataPanelValueToggle(key: string): Promise<void> {
    await interactWhenVisible(this.dataPanelValueToggle, (el) => el.press(key), `Data Panel Value Toggle ${key}`);
  }

  /** The rendered height of the value cell showing `value`. */
  async getAttributeValueHeight(value: string): Promise<number> {
    const box = await this.attributeValue(value).boundingBox();
    if (!box) throw new Error(`Data Panel Attribute Value ${value} is not rendered`);
    return box.height;
  }

  async removeAttribute(key: string): Promise<void> {
    await this.page.mouse.click(10, 10);
    await this.hoverDataPanelAttribute(key);
    await this.clickDataPanelDeleteAttribute();
    await this.clickDataPanelDeleteAttributeConfirm();
    await waitForElementToNotBeVisible(this.dataPanelDeleteAttributeConfirm);
  }
}
