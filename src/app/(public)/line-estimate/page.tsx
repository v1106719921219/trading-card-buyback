import {notFound} from 'next/navigation'
import {SquareCatalog} from '@/components/public/square-catalog'
import {available} from '@/lib/square-line/inbox'
export const metadata={title:'LINE査定のお申し込み｜買取スクエア',robots:{index:false,follow:false}}
export default async function EstimatePage(){
  if(!await available())notFound()
  return <SquareCatalog/>
}
