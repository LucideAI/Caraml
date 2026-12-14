module type COUNTER = sig
  val make : unit -> int ref
  val next : int ref -> int
end
module Counter : COUNTER = struct
  let make () = ref 0
  let next r = incr r; !r
end
let c = Counter.make ()
let _ = Counter.next c
let () = print_int (Counter.next c); print_newline ()
