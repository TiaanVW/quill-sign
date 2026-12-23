import type { FieldKind } from './types';

export const FIELD_LABELS: Record<FieldKind, string> = {
  signature: 'Signature',
  initials: 'Initials',
  fullName: 'Full name',
  firstName: 'First name',
  lastName: 'Surname',
  initialsText: 'Initials (text)',
  date: 'Date',
  email: 'Email',
  phone: 'Phone',
  address: 'Address',
  city: 'City',
  postalCode: 'Postal code',
  country: 'Country',
  company: 'Company',
  jobTitle: 'Job title',
  idNumber: 'ID number',
  text: 'Text',
};
