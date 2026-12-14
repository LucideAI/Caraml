module type S = sig val x : int end
module F (A : S) = struct let y = A.x + 1 end
module B = F (struct let x = 1 end)
let () = print_int B.y; print_newline ()
