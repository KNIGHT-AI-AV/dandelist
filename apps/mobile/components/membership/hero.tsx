import { View } from "react-native";
import { Atmosphere } from "../atmosphere";
import { Backdrop,Photo,Shade,Grain } from "../lux";
export function MembershipHero({photo}:{photo?:string}){return <View importantForAccessibility="no-hide-descendants" aria-hidden style={{height:132,overflow:"hidden",borderRadius:12}}>{photo?<Photo uri={photo}/>:<><Atmosphere/><Backdrop source={require("../../assets/backdrop.jpg")}/></>}<Shade/><Grain/></View>;}
