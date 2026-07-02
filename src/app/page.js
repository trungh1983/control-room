import ControlRoomDashboard from "@/components/control-room/dashboard-client";
import myofficeData from "@/lib/myoffice-data";

const { readControlRoomData } = myofficeData;

export const dynamic = "force-dynamic";

export default async function Home() {
  const initialData = await readControlRoomData();

  return <ControlRoomDashboard initialData={initialData} />;
}
