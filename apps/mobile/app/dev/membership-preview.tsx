/** Production's Metro route context excludes app/dev, and this guard also fails closed on direct imports. */
export default function MembershipPreviewRoute(){
  if(!__DEV__)return null;
  const Preview=require("../../components/membership/preview").default;
  return <Preview/>;
}
