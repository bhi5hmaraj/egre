// Readable ids for the permission scenarios. Each test has its own store, so
// fixed ids do not collide.
import { EntryId, LedgerId, MemberId, OrgId, UserId } from "@egre/domain"
import { BankImportId, ReceiptId } from "@egre/authz"

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`

export const user = (name: string) => UserId.make(name)
export const users = {
  tara: user("tara"),
  kiran: user("kiran"),
  asha: user("asha"),
  dev: user("dev"),
  ravi: user("ravi"),
  meera: user("meera"),
  lena: user("lena"),
  priya: user("priya"),
  sponsor: user("sponsor"),
  stranger: user("stranger"),
  bob: user("bob"),
  alice: user("alice"),
}

export const org = OrgId.make(uuid(0x0100))
export const ledgers = {
  coorg: LedgerId.make(uuid(0x0201)),
  hampi: LedgerId.make(uuid(0x0202)),
  flat: LedgerId.make(uuid(0x0203)),
}
export const members = {
  coorgRavi: MemberId.make(uuid(0x0301)),
  coorgMeera: MemberId.make(uuid(0x0302)),
  coorgPriya: MemberId.make(uuid(0x0303)),
  coorgLena: MemberId.make(uuid(0x0304)),
  hampiAsha: MemberId.make(uuid(0x0305)),
}
export const entries = {
  coorgHomestay: EntryId.make(uuid(0x0404)),
  coorgRaviTicket: EntryId.make(uuid(0x0402)),
  coorgMeeraContribution: EntryId.make(uuid(0x0406)),
  coorgPriyaShare: EntryId.make(uuid(0x0407)),
  coorgLenaShare: EntryId.make(uuid(0x0408)),
}
export const receipt = ReceiptId.make(uuid(0x0501))
export const bankImport = BankImportId.make(uuid(0x0601))

export const id = uuid
