export const profiles = {
  sansiri: {
    name: "Sansiri", billTo: "Thirakhun Co., Ltd.",
    address: "59 Soi Rim Khlong Phra Khanong, Phra Khanong Nuea, Watthana, Bangkok 10110, Thailand",
    taxId: "0105568162483",
    guidance: "Commission and incentive use the net price after both discounts. Commission, incentive and cash bonus include VAT.",
  },
  origin: {
    name: "Origin", billTo: "Origin Condo Bangtao 1 Company Limited",
    address: "496 Moo 9, Samrong Nua, Samut Prakan District, Samut Prakan 10270, Thailand",
    taxId: "0115566013430",
    guidance: "Percentage fees start with the selling price. Commission and fixed incentive default to VAT inclusive.",
  },
  prosper: { name: "Prosper", billTo: "Prosper Hospitality Co., Ltd.", address: "", taxId: "", guidance: "" },
  title: {
    name: "The Title",
    billTo: "Rhom Bho Property PLC.",
    address: "234 Moo 5 Sakhu Subdistrict, Thalang District, Phuket 83110",
    taxId: "0107559000478",
    guidance: "Choose the agreed price and VAT basis.",
  },
  canvaz: { name: "Canvaz", billTo: "", address: "", taxId: "", guidance: "Enter the billing entity and confirm the fee and VAT terms for this sale." },
  other: { name: "Other customer", billTo: "", address: "", taxId: "", guidance: "Enter the customer’s billing details and the agreed fee terms." },
};
export type Developer = keyof typeof profiles;
