/** Core-owned execution scope for a Works-verified booking link. No login or account APIs. */
export type CoreCustomerAccessPort=Readonly<{
  contractVersion:'bonni.customer-access/v1';
  current():{accountId:string;identityId:string;rentalId:string}|null;
  run<T>(input:{identityId:string;rentalId:string},work:(context:{principalId:string})=>Promise<T>):Promise<T>;
}>;
